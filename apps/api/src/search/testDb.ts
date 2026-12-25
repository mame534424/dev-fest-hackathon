// Test helper, not imported by app code. A real Postgres with pgvector, in memory (PGlite), with the
// project's own migrations applied, so tests exercise the same SQL that production runs. No setup needed.
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { SqlClient, SqlDatabase } from "../db/sql.ts";

export const NOW = new Date("2026-12-25T12:00:00Z");
const DAY_MS = 86_400_000;
export const DIM = 768;
export const MODEL = "test-embed-model";

/** A 768-number vector at `degrees` from the x axis: its cosine similarity to `axis()` is cos(degrees). */
export function unitAt(degrees: number): number[] {
  const v = new Array<number>(DIM).fill(0);
  const rad = (degrees * Math.PI) / 180;
  v[0] = Math.cos(rad);
  v[1] = Math.sin(rad);
  return v;
}
export const axis = () => unitAt(0);

export interface NewListing {
  brand?: string | null;
  model?: string | null;
  category?: "LAPTOP" | "PHONE" | "TV";
  specs?: Record<string, unknown>;
  /** null = the post gave no price. */
  price?: number | null;
  negotiable?: boolean;
  condition?: "NEW" | "USED" | "REFURBISHED" | "UNKNOWN";
  availability?: "ACTIVE" | "UNKNOWN" | "SOLD" | "UNAVAILABLE";
  /** null = the post has no date. */
  daysAgo?: number | null;
  /** Position of the listing's vector (degrees from the question). Omit for no vector. */
  at?: number;
  embeddingModel?: string;
  seller?: string;
  channel?: string;
  location?: string | null;
  claims?: unknown;
  store?: { name: string; url?: string } | null;
  /** raw_posts.source. `seed` marks the fake rows of `npm run db:seed`. */
  source?: string;
}

export async function createTestDatabase() {
  const pg = await PGlite.create({ extensions: { vector } });
  const migrations = new URL("../../prisma/migrations/", import.meta.url);
  for (const dir of readdirSync(migrations, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    await pg.exec(readFileSync(new URL(`${dir}/migration.sql`, migrations), "utf8"));
  }

  const sql: SqlDatabase = {
    query: async <T extends object>(text: string, params: readonly unknown[] = []) =>
      (await pg.query<T>(text, [...params])).rows,
    transaction: (run) =>
      pg.transaction((tx) =>
        run({
          query: async <T extends object>(text: string, params: readonly unknown[] = []) =>
            (await tx.query<T>(text, [...params])).rows,
        } satisfies SqlClient),
      ),
  };

  let counter = 0;
  async function add(listing: NewListing = {}): Promise<number> {
    counter += 1;
    const n = counter;
    const {
      brand = `Brand${n}`, model = `Model${n}`, category = "LAPTOP", specs = {}, price = 50000, negotiable = false,
      condition = "USED", availability = "ACTIVE", daysAgo = 1, at, embeddingModel = MODEL,
      seller = `telegram:channel_${n}`, channel = `channel_${n}`, location = null, claims = null, store = null, source = "telegram",
    } = listing;
    const postedAt = daysAgo === null ? null : new Date(NOW.getTime() - daysAgo * DAY_MS).toISOString();

    const product = await pg.query<{ id: number }>(
      `INSERT INTO products (category, brand, model, specs, identity_key) VALUES ($1::"Category", $2, $3, $4::jsonb, $5) RETURNING id`,
      [category, brand, model, JSON.stringify(specs), `test|${n}`],
    );
    const post = await pg.query<{ id: number }>(
      `INSERT INTO raw_posts (source, channel, url, text_redacted, posted_at, status, seller_key)
       VALUES ($5, $1, $2, 'redacted text', ($3::timestamptz AT TIME ZONE 'UTC'), 'EXTRACTED', $4) RETURNING id`,
      [channel, source === "seed" ? `seed://${channel}/${n}` : `https://t.me/${channel}/${n}`, postedAt, seller, source],
    );
    let storeId: number | null = null;
    if (store) {
      const s = await pg.query<{ id: number }>(
        `INSERT INTO stores (display_name, source, public_url) VALUES ($1, 'telegram', $2) RETURNING id`,
        [store.name, store.url ?? `https://t.me/${channel}`],
      );
      storeId = s.rows[0]!.id;
    }
    const listing_ = await pg.query<{ id: number }>(
      `INSERT INTO listings (product_id, store_id, raw_post_id, seller_key, price_etb, price_negotiable, condition, location,
                             availability, posted_at, seller_claims, embedding, embedding_model)
       VALUES ($1, $2, $3, $4, $5, $6, $7::"Condition", $8, $9::"Availability", ($10::timestamptz AT TIME ZONE 'UTC'),
               $11::jsonb, $12::vector, $13)
       RETURNING id`,
      [
        product.rows[0]!.id, storeId, post.rows[0]!.id, seller, price, negotiable, condition, location, availability, postedAt,
        claims === null ? null : JSON.stringify(claims),
        at === undefined ? null : `[${unitAt(at).join(",")}]`,
        at === undefined ? null : embeddingModel,
      ],
    );
    return listing_.rows[0]!.id;
  }

  return { pg, sql, add, close: () => pg.close() };
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;
