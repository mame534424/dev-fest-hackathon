# Architecture: AI Electronics Shopping Assistant (Telegram Mini App)

DevFest Addis 2026, Challenge 01. Submission: Friday 25 December, 20:00.

## 1. Product

A Telegram Mini App, in English and Amharic, where people browse electronics listings, ask buying questions, get up to five recommendations within their budget, and compare items. Every listing shows price, date and original link.

**Categories:** laptops first, then phones and TVs.
**Not in v1:** selling, payments, ordering, stock guarantees.

## 2. Overview

```mermaid
flowchart LR
  T[Public Telegram channels] --> C[Collectors]
  J[Jiji and Engocha, if terms allow] --> C
  C --> P[Remove contacts] --> R[(raw_posts)]
  R --> X[AI extraction] --> V[Validate, normalize, dedupe] --> D[(Postgres + pgvector)]
  V --> E[Embeddings] --> D
  U[Next.js Mini App] <--> A[Express API]
  A <--> D
  A <--> L[LLM interface: Gemini first]
```

## 3. Stack

| Part | Choice |
|---|---|
| Frontend | Next.js, TypeScript, Tailwind, Telegram Mini Apps SDK |
| Backend | Express, TypeScript, Zod |
| Database | Supabase Postgres, pgvector, Prisma (raw SQL for vectors) |
| Collection | Cheerio; Playwright only for JavaScript pages |
| Bot | grammY |
| LLM | Gemini API (`@google/genai`, native function calling) behind an `LLMProvider` interface; free-tier keys rotated by a `KeyPool` |
| Embeddings | Separate multilingual model, configurable |
| Scheduling | Manual `npm run collect`, then node-cron every 6 hours |
| Hosting | Vercel (web), Render or Railway (API, awake during judging) |

```ts
interface LLMProvider {
  generateStructured<T>(input: StructuredInput): Promise<T>; // extraction (JSON, no tools)
  chatWithTools(input: ChatInput): Promise<ChatOutput>;     // conversation (function calling)
  embed(texts: string[]): Promise<number[][]>;
}
```

Model IDs and keys come from environment variables. Keys are comma-separated lists (`GEMINI_CHAT_KEYS`, `GEMINI_INGEST_KEYS`). On a 429 or quota error the `KeyPool` pauses that key for `GEMINI_KEY_COOLDOWN_MS` and moves to the next; when all are paused the app falls back to browse. Chat and ingestion use separate keys, with no fallback between them, so a scrape cannot use up the chat quota. The free-tier quota is per Google project, so each key should come from its own project. Add a second provider (Groq or OpenRouter) only after the full journey works.

## 4. Layout

```
apps/web                Next.js
apps/ingest/            scraping and ingestion (TypeScript); CONTRACT.md, src/sources/
apps/api/prisma/        schema.prisma, migrations/
apps/api/src/
  routes/ middleware/ services/
  scrapers/ pipeline/ ai/ prompts/
  db/ schemas/ scripts/
agent.md  architecture.md  implementation_plan.md  TEAM.md  AI_LOG.md
```

Folders are created when the first file needs them.

## 5. Data model

A **product** is a model and configuration. A **listing** is one offer of it. A **store** is an identified business.

| Table | Columns |
|---|---|
| raw_posts | id, source, channel, url (unique), text_redacted, posted_at, first_seen_at, seller_key, status, error |
| products | id, category, brand, model, specs (jsonb), identity_key (unique), created_at |
| stores | id, display_name, source, public_url |
| listings | id, product_id, store_id (nullable), raw_post_id, price_etb (nullable), price_negotiable, condition, location, warranty, availability, posted_at, first_seen_at, last_seen_at, seller_claims (jsonb), seller_key, source_ad_id, price_history (jsonb), embedding vector(768), embedding_model |
| users | id, telegram_id (unique), language, created_at |
| conversations | id, user_id, requirements (jsonb), created_at, updated_at |
| messages | id, conversation_id, role (USER, ASSISTANT), content, cards (jsonb: `[{listing_id, reason}]`), created_at |
| searches | id, conversation_id, query, filters, result_listing_ids, created_at |

The schema lives in `apps/api/prisma/schema.prisma`; the vector column is read and written with raw SQL.

- raw_posts status: PENDING (not processed, or the model hit a quota or timeout), EXTRACTED, SKIPPED (not a listing), FAILED (invalid output twice).
- One post can produce several listings (one per item in the post).
- A null `price_etb` never matches a budget search. "Negotiable" is a null price with `price_negotiable = true`.
- `messages.cards` stores only listing IDs and reasons; card facts are always re-read from `listings`.
- Condition: NEW, USED, REFURBISHED, UNKNOWN.
- Availability: ACTIVE (seen in the latest successful collection), UNAVAILABLE, UNKNOWN, SOLD (explicitly stated only).
- `t.me/s/` only shows recent pages, so not seeing a post is not proof it is gone. In v1 a listing leaves ACTIVE/UNKNOWN only when a post says it is sold; freshness labels handle age.
- A failed collection changes no availability.
- A channel is not assumed to be a business. Do not store names, phone numbers, profile URLs or raw seller IDs.
- `seller_key` identifies the same seller across reposts without storing who they are: `telegram:<channel>` for Telegram, `<source>:<salted one-way hash>` (HMAC-SHA256 with `SELLER_KEY_SALT`) for sites with seller profiles such as Jiji. It is never shown to users or returned by any API route.
- Unique index on `listings (seller_key, product_id, condition)`. Details and SQL: `apps/ingest/CONTRACT.md`.
- Specs: laptop (cpu, ram_gb, storage_gb, gpu, screen_in); phone (ram_gb, storage_gb, camera_mp, battery_mah); TV (screen_in, resolution, smart).

## 6. Ingestion

Owned by the ingestion teammate, inside `apps/ingest`. It writes the tables; the API only reads them. See `TEAM.md`.

1. Collect. Each source returns `{source, url, text, postedAt}`. Telegram uses public `t.me/s/<channel>` pages.
2. Remove phone numbers and personal contacts before storing or sending to a model.
3. Extract with the LLM into a Zod schema: `is_listing` plus an `items[]` array. Unknown values are null. Non-listings are SKIPPED; a quota or timeout leaves the post PENDING for the next run.
4. Validate shape (Zod) and plausibility (e.g. laptop 5,000 to 1,500,000 ETB, RAM 2 to 128 GB). Retry once with the error sent back, then mark FAILED.
5. Normalize the product and resolve the store only with clear evidence.
6. Dedupe by `seller_key + product + condition`. A repost or a new price from the same seller updates that listing (the old price goes into `price_history`). A different seller or condition is a separate offer, even for the same product.
7. Embed and save.

One failing source never stops the others.

## 7. Conversation

A free-form chat. Gemini drives the conversation with native function calling; there is no agent framework and no fixed question limit. Our code enforces the guardrails. Full turn diagram: `implementation_plan.md`, Flow 2.

Tools given to the model:

| Tool | What the server does |
|---|---|
| `search_listings(filters, query)` | Zod-checks the arguments, runs the search service (SQL filters, then vector rank), returns IDs and facts |
| `get_listing(id)` | Returns one listing's facts |
| `compare_listings(ids)` | Side-by-side facts for 2 to 5 listings already shown in this conversation, with what each advert does not state |
| `present_listings({message, picks:[{listing_id, reason}]})` | Ends the reply: the message and up to five picks to show as cards |

Saved requirements example (`conversations.requirements`, the latest filters used):

```json
{"category":"laptop","budget_max":90000,"use_cases":["programming","design"],
 "condition":["new","used"],"language":"en"}
```

Each `POST /chat` turn:

1. Verify Telegram `initData`, rate-limit, load the last ~20 messages.
2. Gemini answers directly (general advice, labelled), asks one clarifying question (only when a missing detail such as category or budget would change the results a lot; "just show me" means search with stated assumptions), or calls tools. At most 3 searches or lookups per reply; after that the model must call `present_listings`. A later search in the same reply may not be looser than an earlier one (higher budget, less RAM, a dropped filter): the server refuses it.
3. Search: SQL filters first (category, price, specs, condition, availability). Rank by vector similarity and freshness. Similarity never overrides a filter.
4. The server drops any pick whose ID was not returned by this turn's searches. Price, date, specs and link are rendered from the database.
5. If nothing matches, the model says why and asks before widening. The search tool has no "relax" option, so only a new user message can loosen a constraint.
6. Save the messages (with card IDs and reasons), the filters used and a `searches` row.
7. On LLM failure or quota: retry once, then reply with a fallback and suggest browsing.

Buying questions ("Is 8 GB enough for coding?") use model knowledge, labelled as general advice. Replies are not streamed; the UI shows a typing indicator.

Freshness labels (our assumption): 0-7 days recent, 8-30 confirm price, over 30 possibly outdated, no date unknown.

## 8. Compare

Compare happens inside the chat; there is no Compare screen and no `/compare` route. The user names 2 to 5 listings already shown ("compare the Lenovo and the HP", "compare 1 and 3") and the model calls `compare_listings` with their ids.

- The server accepts only ids this conversation has seen, re-reads their facts from the database, and lists what each advert does not state (price, condition, key specs, date).
- The reply compares the facts that differ, calls every gap unknown, says which is better for the user's stated use and why, and ends with questions for the seller. The compared listings are shown as cards; a sold one is named as sold and never shown.
- If a name fits several cards, the model compares the first one shown, says which models it compared and offers another.
- Pasted adverts are not compared in v1.

## 9. Web research (stretch)

For model-specific questions, use search grounding. Show source links and label findings separately from seller claims. Check availability and quota before relying on it.

## 10. API

| Method | Path | Auth |
|---|---|---|
| GET | /health | No |
| GET | /me | Yes |
| GET | /listings | No (filters only); Yes with `q` (free-text question, 20 per user per minute) |
| POST | /chat | Yes (5 messages per user per minute) |
| GET | /history, /history/:id | Yes |
| POST | /web-research (stretch) | Yes |

## 11. Authentication and security

Verify Telegram `initData`: secret = HMAC_SHA256(key="WebAppData", BOT_TOKEN); compare HMAC_SHA256(secret, sorted `key=value` lines without `hash`) with `hash`; reject old `auth_date`. Never trust a user ID from the frontend. Auth is built in the skeleton step. `DEV_AUTH_BYPASS=true` uses a fixed test user for browser testing and the API refuses to start with it when `NODE_ENV=production`. Validate input, rate-limit AI routes, keep secrets out of the repo and logs.

## 12. Screens

Home (ask box, browse, filters), results, product details, history. Compare is part of the chat. Mobile first.

## 13. Failures

| Failure | Behaviour |
|---|---|
| Source down | Use stored data |
| LLM timeout or quota | Rotate to the next key; retry once, then offer browse and filters |
| Invalid JSON | Retry once, then mark failed |
| Embedding failure | SQL search only |
| Research failure | Say it could not be retrieved |

## 14. Phases

Task-by-task detail: `implementation_plan.md`.

**Must have:** authentication, one collector, extraction, search, chat with follow-up, result cards, deploy.
**Should have:** history, Amharic testing, compare, more sources and categories.
**Stretch:** web research, product details research, second LLM provider, scheduling.

## 15. Cost and business

Extract and embed once. Use small models for routine work. Free quotas are limited; check them. Possible buyer: electronics shops paying for buyer enquiries or labelled featured listings (untested).