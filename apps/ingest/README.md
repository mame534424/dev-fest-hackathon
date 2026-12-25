# apps/ingest: scraping and ingestion (TypeScript)

Reads public Telegram shop channels and the classifieds site Addiyon, cleans the posts and writes listings to the database. The backend reads what this writes. Column rules: [CONTRACT.md](./CONTRACT.md).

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
| `sites.addiyon` | addiyon.com. `maxListings`: newest adverts looked at in one run, for laptops and for phones each. Each new one is a page to read and a post for Gemini |
| `sites.foyat` | foyat.com, off: see "Websites". `maxPages`: list pages to read, about 24 laptops each |
| `sites.dagicomputers` | dagicomputers.com, off: see "Websites". `telegramChannel`: the shop's own channel |
| `scrapeEveryHours` | Time between scrapes for `npm run ingest:watch` (0.25 to 168) |
| `lookbackDays` | How many days back to read |
| `maxPagesPerChannel` | Safety cap; a page holds up to about 20 posts |
| `categories` | `LAPTOP`, `PHONE`, `TV`. Posts about anything else are skipped |
| `postsPerRequest` | Posts sent to Gemini in one request (1 to 10). Set to 5; 1 when left out. Above 1 it saves quota; a result that fails its checks is asked for again alone |
| `retry` | How a run recovers from failures, see below |

`ingest:watch` reads the channel list again on every run. Restart it after changing `scrapeEveryHours`.
Posts skipped while a category was off stay skipped when you turn it on.

## Commands (from the repo root)
| Command | What it does |
|---|---|
| `npm run ingest:watch` | Runs the pipeline now and then on the interval, until stopped |
| `npm run pipeline` | collect, extract and embed, once |
| `npm run collect` | Saves new and edited posts to `raw_posts`, contacts removed |
| `npm run extract` | Turns pending posts into products and listings |
| `npm run embed` | Adds a vector to listings that have none |
| `npm run embed -- --all` | Clears every vector and makes them again. If a quota stops it, `npm run embed` does the rest |
| `npm run extract:review -- 20` | Prints posts next to their listings, for checking by hand |
| `npm run search:debug -- "laptop for design"` | Closest listings to a sentence |

Every command can be run again safely.

## How a post becomes a listing
1. The collectors in `sources/` read the adverts. `telegram.ts` reads `t.me/s/<channel>` and pages back to `lookbackDays`.
2. `redact.ts` removes phone numbers, handles and links. The original text is never stored.
3. `extract.ts` asks Gemini for JSON. The answer is checked against the post: a price that is not in the text is rejected (one retry, then `FAILED`), and a spec that is not in the text becomes unknown.
4. `normalize.ts` builds the `identity_key`; `save.ts` runs the upsert from CONTRACT.md. Listings and post status are saved in one transaction.
5. `embed.ts` embeds a short text made from the clean fields, framed as a document for the model in use. The backend embeds the user's query with the same model, framed as a query. The formats are in CONTRACT.md.

## Websites
`sources/site.ts` reads one page at a time with `INGEST_DELAY_MS` between requests, under its own name (`laptop-listings-reader`). It reads `robots.txt` first and never asks for a page it forbids. When a site shows a bot check or refuses, the run leaves it alone and says so; it never tries to get past.

| Site | What is read | Limits |
|---|---|---|
| Addiyon | The newest adverts of the laptop category, and of the phone category when `PHONE` is in `categories`, then each new advert's page: price, specs, condition, area, date. An advert is read again only when its price in the list changed | An advert that is taken down stays as it was |
| Foyat | The list pages only: name, price, area. The adverts' own pages have a bot check, so they are not read | Switched off. Its `robots.txt` bans many AI crawlers and its adverts have a bot check, so we leave the site alone unless it agrees |
| Dagi Computers | Product pages changed inside `lookbackDays` | Switched off. The site answered our reader with a bot check on 25 December. The same shop's Telegram channel is read instead. To switch it on, add `"dagicomputers": { "telegramChannel": "dagilaptop" }` to `sites`, with the shop's agreement |

Jiji and Engocha also use a bot check and are not read. Seller names, profile links and phone numbers are never stored.

## When something fails
A run recovers by itself; nobody has to start it again or clean up. The numbers are in `retry` in `ingest.config.json`.

| Problem | What the run does |
|---|---|
| Telegram page: network error, 5xx or 429 | Up to `fetchAttempts` tries with growing waits, or the wait Telegram asks for. A channel that still fails gets a second try after the others, from the page where it stopped. A missing or private channel is not tried again |
| Gemini timeout or server error | The post waits for the next round of the same run (`rounds`, with waits from `firstWaitSeconds` up to `maxWaitSeconds`). After the last round it stays `PENDING` for the next run |
| Gemini's answer fails the checks | Asked again at once with the reasons, then in the later rounds. After that it stays `FAILED` with the reason, and later runs leave it alone. The checks are the same in every round |
| Gemini's per-minute limit | Waits as long as Gemini asks, else `GEMINI_KEY_COOLDOWN_MS` |
| Gemini's daily limit | Extraction stops and the rest stays `PENDING`; the next run continues |
| Embedding batch fails | Tried again in smaller batches, at last one listing at a time |
| Database connection lost | The statement or transaction runs again, up to `databaseAttempts` times, then the run fails |
| Wrong key, unknown model, refused request | Stops at once with the reason. Waiting would not help |

`ingest:watch` survives a failed run and tries again on the next interval. `npm run pipeline` and `ingest:watch` end each run with one `run finished` line: what was done, what is left and why.

## Known limits
- An edited post is read again only while it is inside `lookbackDays`.
- A short "sold" reply marks everything in the post it answers as sold, also when that post is a price list. A sold message that is not a reply changes nothing.
- Prices that are only in a photo are saved as unknown.
- Gemini's free tier allows 500 requests a day for `gemini-3.5-flash-lite`, about one per post. It resets at midnight Pacific time (11:00 in Addis Ababa in winter). A first run over more posts than that needs a second run the next day.

## Tests
```bash
npm test -w apps/ingest
TEST_DATABASE_URL=postgresql://... npm test -w apps/ingest   # also runs the database tests
```
The database tests need a Postgres server with pgvector where the user may create databases. Each test file uses its own temporary database. Without the variable they are skipped.

`fixtures/telegram-page.html` is synthetic. `fixtures/real-posts.json` holds real public posts after redaction.
