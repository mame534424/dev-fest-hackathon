import type { Db } from "./db.ts";
import { toVector } from "./embed.ts";
import type { Llm } from "./llm.ts";

/** Prints saved listings under the post they came from, to check extraction by hand. */
export async function printReview(db: Db, limit: number): Promise<void> {
  const { rows: posts } = await db.query(
    `SELECT id, url, text_redacted, status, error FROM raw_posts
     WHERE status <> 'PENDING' AND source <> 'seed' ORDER BY posted_at DESC NULLS LAST LIMIT $1`,
    [limit],
  );
  for (const post of posts) {
    console.log(`\n${"=".repeat(80)}\n${post.url}  [${post.status}]${post.error ? ` ${post.error}` : ""}\n\n${post.text_redacted}\n`);
    const { rows } = await db.query(
      `SELECT p.category, p.brand, p.model, p.specs, p.identity_key, l.price_etb, l.price_negotiable, l.condition,
              l.availability, l.location, l.warranty, l.seller_claims
       FROM listings l JOIN products p ON p.id = l.product_id WHERE l.raw_post_id = $1 ORDER BY l.id`,
      [post.id],
    );
    for (const row of rows) console.log("  ->", JSON.stringify(row));
    if (rows.length === 0 && post.status === "EXTRACTED") console.log("  -> no listing points here: a newer post of the same offer replaced it");
  }
  console.log(`\n${posts.length} posts shown`);
}

/** Closest listings to a sentence, by vector only. */
export async function printSearch(db: Db, llm: Llm, query: string): Promise<void> {
  const [vector] = await llm.embed([query], "query");
  const { rows } = await db.query(
    `SELECT round((1 - (l.embedding <=> $1::vector))::numeric, 3) AS similarity, p.brand, p.model, p.specs, l.price_etb, l.condition, r.url
     FROM listings l JOIN products p ON p.id = l.product_id JOIN raw_posts r ON r.id = l.raw_post_id
     WHERE l.embedding_model = $2 ORDER BY l.embedding <=> $1::vector LIMIT 10`,
    [toVector(vector!), llm.embedModel],
  );
  for (const r of rows) console.log(`${r.similarity}  ${r.brand} ${r.model}  ${JSON.stringify(r.specs)}  ${r.price_etb ?? "no price"}  ${r.condition}  ${r.url}`);
  if (rows.length === 0) console.log("No embedded listings yet. Run npm run embed first.");
}
