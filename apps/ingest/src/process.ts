import { type Db, inTransaction, isConnectionError } from "./db.ts";
import { type Category, type ExtractOutcome, extractBatch, extractPost } from "./extract.ts";
import { BadRequestError, type Llm, LlmSetupError, QuotaExhaustedError, TransientLlmError } from "./llm.ts";
import { describeError, growingWait, realSleep, seconds, type Sleep } from "./retry.ts";
import { type PendingPost, retireDroppedOffers, type StoreNames, saveItems } from "./save.ts";

/** How extraction and embedding recover from failures. See `retry` in settings.ts. */
export interface RoundPolicy {
  rounds: number;
  firstWaitMs: number;
  maxWaitMs: number;
  endRoundAfterFailures: number;
  quotaWaits: number;
}

export interface ProcessOptions {
  categories: Category[];
  stores: StoreNames;
  /** Pause between model calls, to stay inside the free tier. */
  delayMs: number;
  /** How long to wait for a per-minute limit when Gemini doesn't say. */
  cooldownMs: number;
  retry: RoundPolicy;
  /** Posts sent to Gemini together in the first round. Default 1. */
  postsPerRequest?: number;
  sleep?: Sleep;
  log?: (message: string) => void;
}

export interface ProcessSummary {
  extracted: number;
  skipped: number;
  failed: number;
  stillPending: number;
  /** Why posts are still pending, or null if none are. */
  pendingReason: string | null;
  inserted: number;
  updated: number;
  /** Listings an edited post no longer offers. */
  retired: number;
}

const RETRY_TEMPERATURE = 0.4;

/**
 * Extracts and saves every pending post, oldest first so price history is in order. Posts that fail are
 * tried again in later rounds of the same run. One still failing after the last round stays FAILED and is
 * not tried by later runs; one that Gemini never answered stays PENDING, and is.
 */
export async function processPending(db: Db, llm: Llm, options: ProcessOptions): Promise<ProcessSummary> {
  const { categories, stores, delayMs, cooldownMs, retry, postsPerRequest = 1, log = console.log } = options;
  const sleep = options.sleep ?? realSleep;
  const summary: ProcessSummary = {
    extracted: 0, skipped: 0, failed: 0, stillPending: 0, pendingReason: null, inserted: 0, updated: 0, retired: 0,
  };

  const { rows: posts } = await db.query<PendingPost>(
    `SELECT id, source, channel, seller_key, url, text_redacted, posted_at
     FROM raw_posts WHERE status = 'PENDING' AND source <> 'seed' ORDER BY posted_at NULLS FIRST, id`,
  );

  async function save(post: PendingPost, outcome: ExtractOutcome): Promise<void> {
    // The listings and the post's new status are saved together, or not at all.
    const counts = await inTransaction(db, async (tx) => {
      const saved = outcome.status === "EXTRACTED" ? await saveItems(tx, post, outcome.items, stores) : null;
      const retired = outcome.status === "FAILED" ? 0 : await retireDroppedOffers(tx, post, saved?.listingIds ?? []);
      await tx.query(`UPDATE raw_posts SET status = $2::"RawPostStatus", error = $3 WHERE id = $1`, [
        post.id, outcome.status, outcome.status === "FAILED" ? outcome.error : null,
      ]);
      return { ...saved, retired };
    });
    summary.inserted += counts.inserted ?? 0;
    summary.updated += counts.updated ?? 0;
    summary.retired += counts.retired;
  }

  let queue = posts;
  const invalid = new Set<number>(); // FAILED in the database
  let answered = false;
  let outOfQuota = false;

  for (let round = 1; round <= retry.rounds && queue.length > 0 && !outOfQuota; round += 1) {
    if (round > 1) {
      const wait = growingWait(round - 1, retry.firstWaitMs, retry.maxWaitMs);
      log(`extract: round ${round} of ${retry.rounds} for ${queue.length} posts, in ${seconds(wait)}`);
      await sleep(wait);
    }
    const again: PendingPost[] = [];
    let quotaWaits = 0;
    let trouble = 0;
    const batched = new Set<number>(); // already sent in a batch
    let ready = new Map<number, ExtractOutcome>(); // accepted from that batch

    for (let i = 0; i < queue.length; ) {
      const post = queue[i]!;
      try {
        let outcome: ExtractOutcome;
        try {
          if (postsPerRequest > 1 && round === 1 && !batched.has(post.id)) {
            const batch = queue.slice(i, i + postsPerRequest);
            ready = await extractBatch(llm, batch.map((p) => ({ id: p.id, text: p.text_redacted })), categories, log);
            for (const p of batch) batched.add(p.id);
            if (!ready.has(post.id)) await sleep(delayMs);
          }
          // The same question at temperature 0 gives the same wrong answer, so later rounds loosen that, never the checks.
          outcome = ready.get(post.id) ?? await extractPost(llm, post.text_redacted, categories, round === 1 ? 0 : RETRY_TEMPERATURE);
          answered = true;
        } catch (err) {
          // Gemini takes our requests but not this text. Before the first answer, the request itself is wrong.
          if (!(err instanceof BadRequestError && answered)) throw err;
          outcome = { status: "FAILED", error: err.message };
        }
        quotaWaits = 0;
        trouble = 0;
        await save(post, outcome);
        invalid.delete(post.id);
        if (outcome.status === "EXTRACTED") summary.extracted += 1;
        if (outcome.status === "SKIPPED") summary.skipped += 1;
        if (outcome.status === "FAILED") {
          invalid.add(post.id);
          again.push(post);
          log(`${post.url}: failed: ${outcome.error.split("\n")[0]}`);
        }
      } catch (err) {
        // Waiting fixes neither of these: stop, and say why.
        if (err instanceof LlmSetupError || isConnectionError(err)) throw err;
        if (err instanceof QuotaExhaustedError) {
          if (err.daily || quotaWaits >= retry.quotaWaits) {
            summary.pendingReason = err.daily ? "Gemini's daily quota is used up" : "Gemini's quota is used up";
            again.push(...queue.slice(i));
            outOfQuota = true;
            break;
          }
          quotaWaits += 1;
          await sleep(err.retryAfterMs ?? cooldownMs);
          continue; // same post again
        }
        summary.pendingReason = describeError(err);
        log(`${post.url}: left pending: ${summary.pendingReason}`);
        again.push(post);
        if (err instanceof TransientLlmError && (trouble += 1) >= retry.endRoundAfterFailures) {
          log("extract: Gemini is not answering, ending this round");
          again.push(...queue.slice(i + 1));
          break;
        }
      }
      i += 1;
      if (i < queue.length && !ready.has(queue[i]!.id)) await sleep(delayMs);
    }
    queue = again;
  }

  summary.failed = invalid.size;
  summary.stillPending = posts.length - summary.extracted - summary.skipped - summary.failed;
  if (summary.stillPending === 0) summary.pendingReason = null;
  log(
    `extract: ${summary.extracted} extracted, ${summary.skipped} skipped, ${summary.failed} failed, ` +
      `${summary.stillPending} still pending${summary.pendingReason ? ` (${summary.pendingReason})` : ""}; ` +
      `listings: ${summary.inserted} new, ${summary.updated} updated, ${summary.retired} no longer offered`,
  );
  return summary;
}
