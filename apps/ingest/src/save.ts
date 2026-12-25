import type { ExtractedItem } from "./contract.ts";
import { type Queryable, utc } from "./db.ts";
import { saysSold } from "./grounding.ts";
import { type NormalizedProduct, normalizeProduct } from "./normalize.ts";

export interface PendingPost {
  id: number;
  source: string;
  channel: string | null;
  seller_key: string | null;
  url: string;
  text_redacted: string;
  posted_at: Date | null;
}

/** Channel names that clearly are businesses, from ingest.config.json. Lowercase name -> shop name. */
export type StoreNames = ReadonlyMap<string, string>;

// Adverts of one product share its row. The parts of the key are the same in all of them, but a screen size or
// graphics card may differ or be missing, so those stay only while every advert says the same.
const FIND_OR_CREATE_PRODUCT = `
INSERT INTO products (category, brand, model, specs, identity_key)
VALUES ($1::"Category", $2, $3, $4::jsonb, $5)
ON CONFLICT (identity_key) DO UPDATE SET specs = (
  SELECT COALESCE(jsonb_object_agg(key, value), '{}')
  FROM jsonb_each(products.specs)
  WHERE key IN ('cpu', 'ram_gb', 'storage_gb')
     OR regexp_replace(lower(value #>> '{}'), 'nvidia|geforce|amd|intel|graphics|[^a-z0-9.]', '', 'g')
      = regexp_replace(lower(EXCLUDED.specs ->> key), 'nvidia|geforce|amd|intel|graphics|[^a-z0-9.]', '', 'g')
)
RETURNING id`;

// Copied from CONTRACT.md. A repost or new price updates the row; an older post never wins.
const UPSERT_LISTING = `
INSERT INTO listings (product_id, store_id, raw_post_id, seller_key, source_ad_id, price_etb,
                      price_negotiable, condition, location, warranty, availability, posted_at, seller_claims)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"Condition", $9, $10, $11::"Availability", $12, $13::jsonb)
ON CONFLICT (seller_key, product_id, condition) DO UPDATE SET
  raw_post_id      = EXCLUDED.raw_post_id,
  source_ad_id     = COALESCE(EXCLUDED.source_ad_id, listings.source_ad_id),
  price_history    = CASE
                       WHEN listings.price_etb IS NOT NULL AND listings.price_etb IS DISTINCT FROM EXCLUDED.price_etb
                       THEN COALESCE(listings.price_history, '[]'::jsonb)
                            || jsonb_build_array(jsonb_build_object('price_etb', listings.price_etb,
                                                                    'seen_at', listings.last_seen_at))
                       ELSE listings.price_history
                     END,
  price_etb        = EXCLUDED.price_etb,
  price_negotiable = EXCLUDED.price_negotiable,
  location         = COALESCE(EXCLUDED.location, listings.location),
  warranty         = COALESCE(EXCLUDED.warranty, listings.warranty),
  availability     = EXCLUDED.availability,
  posted_at        = COALESCE(EXCLUDED.posted_at, listings.posted_at),
  seller_claims    = COALESCE(EXCLUDED.seller_claims, listings.seller_claims),
  last_seen_at     = now()
WHERE listings.posted_at IS NULL OR EXCLUDED.posted_at IS NULL OR EXCLUDED.posted_at >= listings.posted_at
RETURNING id, (xmax = 0) AS inserted`;

async function storeId(tx: Queryable, post: PendingPost, stores: StoreNames): Promise<number | null> {
  const name = post.channel && stores.get(post.channel.toLowerCase());
  if (!name) return null;
  const { rows } = await tx.query(
    `INSERT INTO stores (display_name, source, public_url) VALUES ($1, $2, $3)
     ON CONFLICT (source, public_url) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
    [name, post.source, `https://t.me/${post.channel}`],
  );
  return rows[0].id;
}

/**
 * One post can name the same product twice ("840 G5 45k, with touch 48k"). The table holds one listing per
 * seller, product and condition, so keep the first with a price. Saving both would look like a price change.
 */
function uniqueOffers(items: ExtractedItem[]): { item: ExtractedItem; product: NormalizedProduct }[] {
  const offers = new Map<string, { item: ExtractedItem; product: NormalizedProduct }>();
  for (const item of items) {
    const product = normalizeProduct(item);
    const key = `${product.identityKey}#${item.condition}`;
    const earlier = offers.get(key);
    if (!earlier || (earlier.item.priceEtb === null && item.priceEtb !== null)) offers.set(key, { item, product });
  }
  return [...offers.values()];
}

export interface SaveCounts {
  inserted: number;
  updated: number;
  /** The stored listing comes from a newer post, so nothing changed. */
  older: number;
  listingIds: number[];
}

/** Saves the items of one post. Call it inside a transaction. */
export async function saveItems(tx: Queryable, post: PendingPost, items: ExtractedItem[], stores: StoreNames): Promise<SaveCounts> {
  if (!post.seller_key) throw new Error("post has no seller_key");
  const counts: SaveCounts = { inserted: 0, updated: 0, older: 0, listingIds: [] };
  const store = await storeId(tx, post, stores);
  for (const { item, product } of uniqueOffers(items)) {
    const found = await tx.query(FIND_OR_CREATE_PRODUCT, [
      item.category, product.brand, product.model, JSON.stringify(product.specs), product.identityKey,
    ]);
    const { rows } = await tx.query(UPSERT_LISTING, [
      found.rows[0].id, store, post.id, post.seller_key, post.url.split("/").pop(), item.priceEtb, item.priceNegotiable,
      item.condition, item.location, item.warranty, item.sold ? "SOLD" : "ACTIVE", utc(post.posted_at),
      item.sellerClaims ? JSON.stringify(item.sellerClaims) : null,
    ]);
    if (rows.length > 0) counts.listingIds.push(rows[0].id);
    if (rows.length === 0) counts.older += 1;
    else if (rows[0].inserted) counts.inserted += 1;
    else counts.updated += 1;
  }
  return counts;
}

/**
 * An edited post may no longer offer what it did before. Listings that came from this post and are not in
 * `stillOffered` stop being shown: SOLD if the post says so, else UNAVAILABLE. Nothing is deleted.
 */
export async function retireDroppedOffers(tx: Queryable, post: PendingPost, stillOffered: number[]): Promise<number> {
  const result = await tx.query(
    `UPDATE listings SET availability = $2::"Availability", last_seen_at = now()
     WHERE raw_post_id = $1 AND id <> ALL($3::int[]) AND availability IN ('ACTIVE', 'UNKNOWN')`,
    [post.id, saysSold(post.text_redacted) ? "SOLD" : "UNAVAILABLE", stillOffered],
  );
  return result.rowCount ?? 0;
}
