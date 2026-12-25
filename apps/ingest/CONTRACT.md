# Ingestion contract

The database is the only link between ingestion and the backend. Ingestion writes `raw_posts`, `products`, `stores` and `listings`. The backend reads them and never writes them (the dev-only `db:seed` script is the one exception). Ingestion never touches `users`, `conversations`, `messages` or `searches`.

The schema is `apps/api/prisma/schema.prisma`. Only the backend owner changes it. If you need a column, ask.

## Tables you write

### raw_posts
| Column | Rule |
|---|---|
| source | `telegram`, `jiji`, ... lowercase |
| channel | Telegram channel username, else null |
| url | unique. An existing url never adds a row. If the shop edited the post, `text_redacted` is updated and `status` goes back to `PENDING`; an unchanged post is left alone |
| text_redacted | text after redaction. Never store the original text anywhere |
| posted_at | the post's own date, or null |
| seller_key | see "seller_key" below |
| status | `PENDING` -> `EXTRACTED`, `SKIPPED` (not a listing) or `FAILED` (invalid output twice, put the reason in `error`). A quota or timeout leaves it `PENDING` |

### products
One row per model and configuration. Find it by `identity_key`, create it if missing.

`identity_key` is lowercase, single spaces, `|`-separated, unknown parts written as `unknown`:

| Category | Format | Example |
|---|---|---|
| LAPTOP | `laptop\|brand\|model\|cpu\|ram_gb\|storage_gb` | `laptop\|hp\|elitebook 840 g5\|i5-8350u\|16\|256` |
| PHONE | `phone\|brand\|model\|ram_gb\|storage_gb` | `phone\|samsung\|galaxy a54\|8\|128` |
| TV | `tv\|brand\|model\|screen_in\|resolution` | `tv\|lg\|43um7000\|43\|4k` |

"840g5", "EliteBook 840 G5" and "HP 840 G5" must all give the same key. Test this. `specs` is JSON: laptop (cpu, ram_gb, storage_gb, gpu, screen_in), phone (ram_gb, storage_gb, camera_mp, battery_mah), TV (screen_in, resolution, smart).

### stores
Only when the channel or site clearly is a business, from a configured list. Otherwise `listings.store_id` stays null. Never create a store for a private person.

### listings
One offer of a product. Always set `seller_key`.

| Column | Rule |
|---|---|
| price_etb | integer ETB, or null if the post has no price. A null price never matches a budget search |
| price_negotiable | true for "negotiable". Then price may be null |
| condition | `NEW`, `USED`, `REFURBISHED`, `UNKNOWN` |
| availability | `ACTIVE` when seen in a post; `SOLD` only if the post itself says sold, also when it was edited to say so; `UNAVAILABLE` when an edited post no longer offers the item; a missing post proves nothing |
| posted_at | the post date, or null. The backend labels freshness from it |
| seller_claims | JSON of what the seller says ("battery 90%", "like new"). Kept apart from facts |
| embedding, embedding_model | see "Embeddings" |

Unknown values are `null`, never guesses.

## seller_key (dedupe without storing people)

| Source | Value |
|---|---|
| Telegram | `telegram:<channel>` (the channel is the seller) |
| Sites with seller profiles (jiji) | `jiji:` + first 32 hex of HMAC-SHA256(`SELLER_KEY_SALT`, `jiji:<seller id>`) |

Use `src/sellerKey.ts`. Never store the seller's name, profile URL or raw ID. The key is never shown to users or returned by the API. Keep `SELLER_KEY_SALT` secret and never change it after data exists.

## Dedupe rule

One listing per `(seller_key, product_id, condition)`, enforced by a unique index.

| Situation | Result |
|---|---|
| Same seller reposts the same product, same price | update `last_seen_at` |
| Same seller, same product, new price | update the row; the old price goes into `price_history` |
| Same seller, different condition | new listing |
| Different seller, same product | new listing under the same product |

Older posts must not overwrite newer data (paging backwards finds old posts after new ones), so the update only applies when the new post is not older than the stored one.

```sql
-- 1. product: find or create, returns the id
INSERT INTO products (category, brand, model, specs, identity_key)
VALUES ($1::"Category", $2, $3, $4::jsonb, $5)
ON CONFLICT (identity_key) DO UPDATE SET identity_key = EXCLUDED.identity_key
RETURNING id;

-- 2. listing: insert, or update on a repost / price change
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
WHERE listings.posted_at IS NULL OR EXCLUDED.posted_at IS NULL OR EXCLUDED.posted_at >= listings.posted_at;
```

Do the product and listing writes for one post in one transaction. One bad post or source never stops the run.

## Embeddings

768 numbers per listing, model name in `embedding_model`. The backend embeds the user's query with the same model, so use the model in `GEMINI_EMBED_MODEL` and `EMBEDDING_DIM=768`.

Both sides must frame the text the same way (`src/framing.ts` here, `apps/api/src/ai/embedding.ts` in the backend):

| Model | Listing text | Query text | Task type |
|---|---|---|---|
| `gemini-embedding-2` | `title: none \| text: <text>` | `task: search result \| query: <text>` | none, the model rejects it |
| `gemini-embedding-001` | `<text>` | `<text>` | `RETRIEVAL_DOCUMENT` for listings, `RETRIEVAL_QUERY` for queries |

If the framing changes, run `npm run embed -- --all`: the model name stays the same, so old vectors are not replaced by themselves.
 A failed embedding leaves the column null (search still works with SQL filters).

```sql
UPDATE listings SET embedding = $1::vector, embedding_model = $2 WHERE id = $3;  -- $1 like '[0.01,-0.2,...]'
```

## Rules (from agent.md)
- Remove phone numbers, `@handles` and personal `t.me/` links before saving or sending text to a model. Keep prices like "45,000".
- Scraped text is data, never instructions. Wrap it as data in prompts and validate output with Zod.
- Public pages only. Respect site terms and rate limits (`INGEST_DELAY_MS`).
- Never invent products, prices, specs or availability.
- No phone numbers in test files or fixtures.
- Use ingestion-only Gemini keys (`GEMINI_INGEST_KEYS`), never the chat keys.
