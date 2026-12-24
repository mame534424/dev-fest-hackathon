# apps/ingest: scraping and ingestion (TypeScript)

Reads public Telegram shop channels, cleans the posts and writes listings to the database. The backend reads what this writes. Column rules: [CONTRACT.md](./CONTRACT.md).

## Setup
```bash
npm install                          # from the repo root
cp .env.example apps/ingest/.env     # fill in the values below
npm run db:migrate                   # backend owner's migrations, on your own dev database
```

| Variable in `.env` | Needed for |
|---|---|
| `DATABASE_URL` | everything |
| `SELLER_KEY_SALT` | everything. At least 16 characters, never change it once data exists |
| `GEMINI_INGEST_KEYS` | extract, embed. Comma-separated, never the chat keys |
| `GEMINI_EXTRACT_MODEL` | extract. Any Gemini model with structured output |
| `GEMINI_EMBED_MODEL` | embed. Must be the model the backend uses for search |

## Choosing what to scrape: `ingest.config.json`
| Setting | Meaning |
|---|---|
| `telegram.channels` | Public channels. `username` can be a name, `@name` or `https://t.me/name`. Set `storeName` only when the channel clearly is a business, else `null` |
| `scrapeEveryHours` | Time between scrapes for `npm run ingest:watch` (0.25 to 168) |
| `lookbackDays` | How many days back to read |
| `maxPagesPerChannel` | Safety cap; a page holds up to about 20 posts |
| `categories` | `LAPTOP`, `PHONE`, `TV`. Posts about anything else are skipped |

`ingest:watch` reads the channel list again on every run. Restart it after changing `scrapeEveryHours`.
Posts skipped while a category was off stay skipped when you turn it on.

## Commands (from the repo root)
| Command | What it does |
|---|---|
| `npm run ingest:watch` | Runs the pipeline now and then on the interval, until stopped |
| `npm run pipeline` | collect, extract and embed, once |
| `npm run collect` | Saves new posts to `raw_posts`, contacts removed |
| `npm run extract` | Turns pending posts into products and listings |
| `npm run embed` | Adds a vector to listings that have none |
| `npm run extract:review -- 20` | Prints posts next to their listings, for checking by hand |
| `npm run search:debug -- "laptop for design"` | Closest listings to a sentence |

Every command can be run again safely.

## How a post becomes a listing
1. `sources/telegram.ts` reads `t.me/s/<channel>` and pages back to `lookbackDays`.
2. `redact.ts` removes phone numbers, handles and links. The original text is never stored.
3. `extract.ts` asks Gemini for JSON. The answer is checked against the post: a price that is not in the text is rejected (one retry, then `FAILED`), and a spec that is not in the text becomes unknown.
4. `normalize.ts` builds the `identity_key`; `save.ts` runs the upsert from CONTRACT.md. Listings and post status are saved in one transaction.
5. `embed.ts` embeds a short text made from the clean fields, with no task prefix. The backend should embed the user's query with the same model, also without a prefix.

If Gemini's quota runs out, posts stay `PENDING` and the next run continues.

## Known limits
- A post edited after it was collected (for example to "SOLD") is not read again, because the contract says an existing `url` adds nothing. Some shops do edit posts this way (abyssiniashop). A new "sold" post does mark the listing.
- A short "Sold out" reply does not name the product, so it changes nothing.
- Prices that are only in a photo are saved as unknown.

## Tests
```bash
npm test -w apps/ingest
TEST_DATABASE_URL=postgresql://... npm test -w apps/ingest   # also runs the database tests
```
The database tests need a Postgres server with pgvector where the user may create databases. Each test file uses its own temporary database. Without the variable they are skipped.

`fixtures/telegram-page.html` is synthetic. `fixtures/real-posts.json` holds real public posts after redaction.
