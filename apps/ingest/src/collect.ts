import { type CollectedPost, type Collector, collectedPostSchema } from "./contract.ts";
import type { Queryable } from "./db.ts";
import { utc } from "./db.ts";
import { redact } from "./redact.ts";

export interface CollectSummary {
  collected: number;
  added: number;
  failed: number;
}

/** The only way a post reaches the database. Redacts first; the original text is never stored or logged. */
export async function saveRawPost(db: Queryable, post: CollectedPost): Promise<boolean> {
  const p = collectedPostSchema.parse(post);
  const result = await db.query(
    `INSERT INTO raw_posts (source, channel, seller_key, url, text_redacted, posted_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (url) DO NOTHING`,
    [p.source, p.channel, p.sellerKey, p.url, redact(p.text), utc(p.postedAt)],
  );
  return result.rowCount === 1;
}

/** Runs every collector and saves the posts. One failing source or post never stops the rest. */
export async function collectAll(db: Queryable, collectors: Collector[], log = console.log): Promise<CollectSummary> {
  const summary: CollectSummary = { collected: 0, added: 0, failed: 0 };
  for (const collector of collectors) {
    let posts: CollectedPost[];
    try {
      posts = await collector.collect();
    } catch (err) {
      log(`${collector.source}: collection failed: ${(err as Error).message}`);
      continue;
    }
    for (const post of posts) {
      summary.collected += 1;
      try {
        if (await saveRawPost(db, post)) summary.added += 1;
      } catch (err) {
        summary.failed += 1;
        log(`${post.url}: not saved: ${(err as Error).message}`);
      }
    }
  }
  log(`collect: ${summary.collected} posts read, ${summary.added} new, ${summary.failed} failed`);
  return summary;
}
