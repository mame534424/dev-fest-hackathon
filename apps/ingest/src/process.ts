import { type Db, inTransaction } from "./db.ts";
import { type Category, extractPost } from "./extract.ts";
import { type Llm, LlmSetupError, QuotaExhaustedError, TransientLlmError } from "./llm.ts";
import { type PendingPost, retireDroppedOffers, type StoreNames, saveItems } from "./save.ts";

export interface ProcessOptions {
  categories: Category[];
  stores: StoreNames;
  /** Pause between model calls, to stay inside the free tier. */
  delayMs: number;
  /** How long to wait when every key is over its per-minute limit. */
  cooldownMs: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

export interface ProcessSummary {
  extracted: number;
  skipped: number;
  failed: number;
  stillPending: number;
  inserted: number;
  updated: number;
  /** Listings an edited post no longer offers. */
  retired: number;
}

// After this many waits in a row the limit is the daily one: stop and leave the rest for the next run.
const MAX_QUOTA_WAITS = 2;
const MAX_TROUBLE_IN_A_ROW = 3;

/** Extracts and saves every pending post, oldest first so price history is in order. */
export async function processPending(db: Db, llm: Llm, options: ProcessOptions): Promise<ProcessSummary> {
  const { categories, stores, delayMs, cooldownMs, log = console.log } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const summary: ProcessSummary = { extracted: 0, skipped: 0, failed: 0, stillPending: 0, inserted: 0, updated: 0, retired: 0 };

  const { rows: posts } = await db.query<PendingPost>(
    `SELECT id, source, channel, seller_key, url, text_redacted, posted_at
     FROM raw_posts WHERE status = 'PENDING' AND source <> 'seed' ORDER BY posted_at NULLS FIRST, id`,
  );
  let quotaWaits = 0;
  let trouble = 0;

  for (let i = 0; i < posts.length; ) {
    const post = posts[i]!;
    try {
      const outcome = await extractPost(llm, post.text_redacted, categories);
      quotaWaits = 0;
      trouble = 0;
      // The listings and the post's new status are saved together, or not at all.
      const counts = await inTransaction(db, async (tx) => {
        const saved = outcome.status === "EXTRACTED" ? await saveItems(tx, post, outcome.items, stores) : null;
        const retired = outcome.status === "FAILED" ? 0 : await retireDroppedOffers(tx, post, saved?.listingIds ?? []);
        await tx.query(`UPDATE raw_posts SET status = $2::"RawPostStatus", error = $3 WHERE id = $1`, [
          post.id, outcome.status, outcome.status === "FAILED" ? outcome.error : null,
        ]);
        return { ...saved, retired };
      });
      if (outcome.status === "EXTRACTED") summary.extracted += 1;
      if (outcome.status === "SKIPPED") summary.skipped += 1;
      if (outcome.status === "FAILED") {
        summary.failed += 1;
        log(`${post.url}: failed: ${outcome.error.split("\n")[0]}`);
      }
      summary.inserted += counts.inserted ?? 0;
      summary.updated += counts.updated ?? 0;
      summary.retired += counts.retired;
    } catch (err) {
      if (err instanceof LlmSetupError) throw err;
      if (err instanceof QuotaExhaustedError) {
        if (quotaWaits >= MAX_QUOTA_WAITS) {
          log("extract: Gemini quota is used up; the rest waits for the next run");
          break;
        }
        quotaWaits += 1;
        await sleep(cooldownMs);
        continue; // same post again
      }
      log(`${post.url}: left pending: ${(err as Error).message}`);
      if (err instanceof TransientLlmError && (trouble += 1) >= MAX_TROUBLE_IN_A_ROW) {
        log("extract: Gemini is not answering; the rest waits for the next run");
        break;
      }
    }
    i += 1;
    if (i < posts.length) await sleep(delayMs);
  }

  summary.stillPending = posts.length - summary.extracted - summary.skipped - summary.failed;
  log(
    `extract: ${summary.extracted} extracted, ${summary.skipped} skipped, ${summary.failed} failed, ${summary.stillPending} still pending; ` +
      `listings: ${summary.inserted} new, ${summary.updated} updated, ${summary.retired} no longer offered`,
  );
  return summary;
}
