import { type CollectedPost, type Collector, collectedPostSchema } from "./contract.ts";
import type { Queryable } from "./db.ts";
import { isConnectionError, utc } from "./db.ts";
import { redact } from "./redact.ts";

export interface CollectSummary {
  collected: number;
  added: number;
  /** Seen before, but the shop has changed the text since. They are extracted again. */
  edited: number;
  failed: number;
  /** Channels that could not be read completely, even after trying again. */
  incomplete: string[];
}

/** The only way a post reaches the database. Redacts first; the original text is never stored or logged. */
export async function saveRawPost(db: Queryable, post: CollectedPost): Promise<"added" | "edited" | "unchanged"> {
  const p = collectedPostSchema.parse(post);
  const result = await db.query(
    `INSERT INTO raw_posts (source, channel, seller_key, url, text_redacted, posted_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (url) DO UPDATE SET text_redacted = EXCLUDED.text_redacted, status = 'PENDING', error = NULL
       WHERE raw_posts.text_redacted IS DISTINCT FROM EXCLUDED.text_redacted
     RETURNING (xmax = 0) AS inserted`,
    [p.source, p.channel, p.sellerKey, p.url, redact(p.text), utc(p.postedAt)],
  );
  if (result.rows.length === 0) return "unchanged";
  return result.rows[0].inserted ? "added" : "edited";
}

/** The texts already saved from one source, by url. */
export async function savedTexts(db: Queryable, source: string): Promise<Map<string, string>> {
  const { rows } = await db.query("SELECT url, text_redacted FROM raw_posts WHERE source = $1", [source]);
  return new Map(rows.map((r) => [r.url, r.text_redacted]));
}

/** Runs every collector and saves the posts. One failing source or post never stops the rest. */
export async function collectAll(db: Queryable, collectors: Collector[], log = console.log): Promise<CollectSummary> {
  const summary: CollectSummary = { collected: 0, added: 0, edited: 0, failed: 0, incomplete: [] };
  for (const collector of collectors) {
    let posts: CollectedPost[];
    try {
      posts = await collector.collect();
    } catch (err) {
      log(`${collector.source}: collection failed: ${(err as Error).message}`);
      summary.incomplete.push(collector.source);
      continue;
    }
    summary.incomplete.push(...(collector.incomplete ?? []));
    for (const post of posts) {
      summary.collected += 1;
      try {
        const result = await saveRawPost(db, post);
        if (result !== "unchanged") summary[result] += 1;
      } catch (err) {
        if (isConnectionError(err)) throw err; // the next post would fail too
        summary.failed += 1;
        log(`${post.url}: not saved: ${(err as Error).message}`);
      }
    }
  }
  log(`collect: ${summary.collected} posts read, ${summary.added} new, ${summary.edited} edited, ${summary.failed} failed`);
  return summary;
}
