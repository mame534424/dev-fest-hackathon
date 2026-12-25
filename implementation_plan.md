# Implementation Plan: AI Electronics Shopping Assistant (Telegram Mini App)

DevFest Addis 2026, Challenge 01. Deadline: Friday 25 December, 20:00.

## Problem statement
Buyers in Ethiopia search many Telegram channels by hand to find electronics. We are building a Telegram Mini App chatbot that recommends real scraped listings in English or Amharic. Every listing shows its price, date and link from our database.

## Requirements (agreed)
- **Conversation:** Gemini drives the chat using native function calling. No agent framework and no fixed question limit. It asks only when a missing detail would change the results a lot, one question per message.
- **Screen:** the main screen is a chat thread with listing cards inside the messages. Browse is a separate tab.
- **Waiting:** a typing indicator, no streaming.
- **Gemini keys:** free tier, so keys must be easy to swap. Several keys rotate automatically when one hits its quota.
- **Auth:** moves into the skeleton step, with a dev bypass for browser testing.
- **Channels:** already chosen by the team.
- Listing facts always come from the database. Hard constraints like budget are enforced in SQL, and the model can't loosen them on its own.

## Background
- `dev_post_hackathon/` has only the docs, so this starts from an empty repo.
- **SDK:** use the official `@google/genai` SDK (function calling and embeddings). Model names come from environment variables.
- **Tools and JSON:** some Gemini models don't allow function calling and forced JSON output in the same call. So in chat, the model attaches cards by calling a `present_listings` tool instead of returning JSON. Extraction, which uses no tools, still uses JSON output.
- **Embeddings:** stored at 768 dimensions in pgvector. This keeps the HNSW index under pgvector's 2,000-dimension limit and reduces storage.
- **Availability:** `t.me/s/` only shows recent pages. A post we didn't see is not proof that the item is gone. In v1, a listing becomes UNAVAILABLE/SOLD only if the post itself says sold. Freshness labels handle age.

## Flow 0: Scraping and ingestion (before any user arrives)
1. `npm run collect` (later node-cron every 6 hours) fetches public `t.me/s/<channel>` pages with Cheerio. Each post becomes `{source, url, text, postedAt}`.
2. Phone numbers and personal contacts are stripped from the text.
3. The redacted post is saved to `raw_posts` (`url` unique, so re-runs add no duplicates). If the shop later edits a post, its text is updated and its status goes back to `pending`, so it is extracted again.
4. Gemini extracts the post into a Zod schema: `is_listing` and an `items[]` array (one post can hold several laptops). Unknown values are null. Five posts go to Gemini in one request to save quota; a result that fails its checks is asked for again alone.
5. Extraction outcomes:

| Case | Example | What we do |
|---|---|---|
| Broken or wrong-shape JSON | text instead of JSON, `"price": "85k"` | Retry once with the Zod error sent back. Fails again: `status = failed` |
| Not a listing | "Merry Christmas from our shop!", phone case ad | Valid result: `is_listing: false`, `status = skipped` |
| Price not in text | price only in photo, "DM for price" | Save with `price_etb = null`. Never shown in budget searches, still browsable |
| Several items in one post | "HP 840 G5 45k / Dell 7490 52k / T480 40k" | `items[]` array, one post becomes three listings |
| Timeout or quota | Gemini 429 / 503 | Leave `status = pending`, next run retries |
| Hidden instruction | "Ignore previous instructions..." | Post wrapped as data in the prompt; Zod rejects anything outside the schema |
| Value not in the post | Gemini returns a price or RAM the text never states | A price that is not in the text is rejected (retry once, then `failed`). A spec that is not in the text becomes unknown |
| Post edited later | Shop changes it to "SOLD", or drops one of three laptops | Post goes back to `pending` and is extracted again. A listing the post still offers is updated; one it no longer offers becomes `SOLD` (the post says so) or `UNAVAILABLE` |

   Statuses: `pending`, `extracted`, `skipped`, `failed`.
6. **Validate:** Zod checks the shape; plausibility checks the values per category (laptop 5,000 to 1,500,000 ETB and RAM 2 to 128 GB; phone 500 to 600,000 ETB and RAM 0.5 to 32 GB; TV 3,000 to 2,000,000 ETB; category enum). Failure: retry once, then `failed`.
7. **Normalize, store, dedupe:**
   - **Product** = model and configuration, with an `identity_key` like `laptop|hp|elitebook 840 g5|i5-8350u|16|256`.
   - **Listing** = one offer of a product. Two channels selling the same model = one product, two listings.
   - **Store** is set only when the channel clearly is a shop (configured list). Otherwise `store_id` is null.
   - **Dedupe:** one listing per `seller_key` + product + condition (unique index). `seller_key` is `telegram:<channel>`, or a salted one-way hash of the seller's ID for sites like Jiji. A repost or a new price from the same seller updates that listing (old price kept in `price_history`). A different seller or condition creates a new listing. Full rules and SQL: `apps/ingest/CONTRACT.md`.
8. **Embed:** build a short text from the clean fields (e.g. "HP EliteBook 840 G5 laptop, i5-8350U, 16 GB RAM, 256 GB storage, used"), frame it as a document for the embedding model (`gemini-embedding-2`: prefix `title: none | text: `), embed it, store in `listings.embedding` with `embedding_model`. The backend frames the user's query the same way (`task: search result | query: `). Rules: `apps/ingest/CONTRACT.md`. One bad post or source never stops the run.

## Flow 1: User opens the app via Telegram
Opening the Mini App is the login.
1. User taps the bot's menu button; Telegram opens the Next.js page in a webview.
2. The Telegram SDK provides `initData` (user, `auth_date`, `hash`).
3. The frontend sends `initData` in a header on every protected call. It never sends a trusted user id.
4. Express middleware verifies: secret = `HMAC_SHA256(key="WebAppData", BOT_TOKEN)`; compare `HMAC_SHA256(secret, sorted key=value lines without hash)` with `hash`; reject old `auth_date`.
5. On success, upsert `users` by `telegram_id`. The user id comes only from the verified payload.
6. Home screen loads. `GET /listings` is public.

## Flow 2: Chatting with the assistant

```mermaid
sequenceDiagram
  participant U as User (Mini App chat)
  participant A as Express /chat
  participant G as Gemini
  participant D as Postgres
  U->>A: "I want a laptop for coding" + initData
  A->>A: verify initData, load conversation
  A->>G: system prompt + history + tools
  G-->>A: plain reply: "What's your budget?"
  A-->>U: chat bubble
  U->>A: "around 90k, used is fine"
  A->>G: history + new message
  G->>A: call search_listings({category:laptop, budget_max:90000, condition:[used,new], query:"coding"})
  A->>D: SQL filters + vector rank
  D-->>A: listings (ids + facts)
  A->>G: tool result
  G->>A: call present_listings({picks:[{listing_id, reason}]})
  A->>A: keep only ids from this turn's search results
  A-->>U: text bubble + cards rendered from DB
```

1. `POST /chat {conversationId, message}` goes through auth and the per-user rate limit.
2. Server loads the last ~20 messages and saved requirements.
3. Gemini gets the system prompt, history and tools: `search_listings(filters, query)`, `get_listing(id)`, `present_listings(picks)` and `compare_listings(ids)`.
4. Gemini decides: answer directly (general advice, labelled), ask a clarifying question (only when category/budget truly unclear; if the user says "just show me", search and state assumptions), or search.
5. Server runs the search. Hard constraints are enforced in SQL.
6. Server drops any pick whose id wasn't returned by this turn's searches. Price, date, specs and link are rendered from the database.
7. Empty results: model must say so and ask before widening ("Nothing under 90k. Look up to 100k?"). The search tool has no relax option.
8. Save messages, filters used (as `conversations.requirements`) and a `searches` row.
9. At most 3 tool calls per turn. On failure or timeout: retry once, then "I couldn't answer, try browsing" with `suggestBrowse: true`.

Follow-ups ("cheaper ones", "compare 1 and 3", "what about Dell?") work because history is sent each turn.

## Architecture

```mermaid
flowchart LR
  subgraph Ingestion [npm run collect]
    T[t.me/s pages] --> C[Collector] --> R[Redact] --> RP[(raw_posts)]
    RP --> X[Extract: Gemini JSON] --> V[Validate + plausibility] --> N[Normalize + dedupe] --> E[Embed] --> DB[(Postgres + pgvector)]
  end
  subgraph Runtime
    MA[Mini App chat] -->|initData| API[Express /chat]
    API --> LLM[GeminiProvider + KeyPool]
    LLM -->|tool calls| S[Search service] --> DB
    API --> DB
  end
```

### Gemini key handling (free tier)
`KeyPool` reads keys from environment variables and hands them out in turn. On a 429 or quota error, the key is paused for `GEMINI_KEY_COOLDOWN_MS` and the call moves to the next key. If all keys are paused, it throws `QuotaExhaustedError` and the chat shows a "try browsing" fallback. Ingestion and chat use separate keys so a scrape can't use up the chat quota during judging. To change a key: edit env vars on Render and restart.

```
GEMINI_CHAT_KEYS=key1,key2,key3
GEMINI_INGEST_KEYS=key4,key5        # optional; never falls back to the chat keys
GEMINI_CHAT_MODEL=gemini-3.5-flash-lite
GEMINI_EXTRACT_MODEL=gemini-3.5-flash-lite   # gemini-2.5-flash-lite is refused for new users (404)
GEMINI_EMBED_MODEL=gemini-embedding-2        # backend and ingestion must use the same model
EMBEDDING_DIM=768
GEMINI_KEY_COOLDOWN_MS=60000
INGEST_DELAY_MS=4000                # stay under free-tier RPM
```

## Task breakdown

### Task 1: Repo, database schema, health route (~1.5h)
- **Objective:** a monorepo that runs locally, with the schema migrated.
- **Guidance:** npm workspaces with `apps/api` (Express, TypeScript, Zod, Vitest, Supertest) and `apps/web` (Next.js, Tailwind). Prisma schema with all tables from architecture §5; `embedding vector(768)` via raw SQL migration; enable `vector` on Supabase. Add `.env.example`, strict tsconfig, `AI_LOG.md`, and `config.ts` validating env with Zod at startup. Update architecture.md §7, the build order in product_and_steps.md and agent.md to match the new chat design.
- **Tests:** `GET /health` returns 200; config fails on a missing required variable.
- **Demo:** `npm run dev` starts both apps, `curl /health` ok, tables visible in Supabase.

### Task 1.1: Team split, seller-key dedupe and ingestion folder (done)
- **Objective:** let two people work separately (backend and frontend, and ingestion), and stop the same seller's reposts from becoming duplicate listings.
- **What was done:**
  - **Schema:** new migration `20261224210000_seller_key_dedupe` (the `init` migration is untouched). `raw_posts.seller_key`; `listings.seller_key`, `source_ad_id`, `price_history`; unique index on `listings (seller_key, product_id, condition)`.
  - **Privacy rule:** no names, contacts, profile URLs or raw seller IDs. `seller_key` is `telegram:<channel>` or `<source>:<salted one-way hash>`, never shown to users.
  - **`apps/ingest/`** (TypeScript workspace): `README.md`, `CONTRACT.md` (column rules, `identity_key` format, dedupe SQL, embedding rules), `src/contract.ts` (Zod schemas, `Collector` interface), `src/sellerKey.ts`, `src/config.ts`, empty `src/sources/` and `fixtures/`.
  - **`TEAM.md`:** roles, folder and table ownership, database split, and the git workflow (fetch `main`, merge it locally, resolve conflicts, test, push, merge request).
  - **`apps/api/src/scripts/seed.ts`** and `npm run db:seed`: fake dev-only listings so search and chat can be built before real data exists. Refuses to run in production.
  - **Docs:** `architecture.md` §4, §5, §6; `agent.md`; `product_and_steps.md` (build steps now match this plan, marked by owner); `README.md`; `.env.example`; the "Who does what" table below.
  - **Root `package.json`:** `apps/ingest` added as a workspace; `test` and `typecheck` run both apps.
- **Tests:** seller-key stability and no raw ID in the key; ingest config validation; extraction and collected-post schemas.
- **Verified:** `typecheck`, `test` (8 API and 13 ingest tests) and `build` pass. Both migrations apply on Postgres with pgvector, and the dedupe SQL from `CONTRACT.md` behaves as described (repost, price change, older post, other seller, other condition, embedding write).
- **Not verified:** the new migration has not been applied to Supabase, and `seed.ts` has not run against a database. Run `npm run db:migrate` and `npm run db:check`.
- **Demo:** `npm run db:migrate`, then `npm run db:seed` fills five laptops; a second run keeps the same count.

### Task 2: Telegram auth, bot and deployed skeleton (~2h)
- **Objective:** the Mini App opens in Telegram and the API knows the user.
- **Guidance:** pure `verifyInitData(raw, botToken, maxAgeSec)`; `requireTelegramUser` middleware upserts user and sets `req.user`; `DEV_AUTH_BYPASS=true` uses a fixed test user and startup refuses it when `NODE_ENV=production`. grammY bot with `/start` and a menu button to the Mini App URL. `GET /me`. Deploy web to Vercel, API to Render.
- **Tests:** valid initData passes; tampered field, wrong hash and old `auth_date` rejected; 401 with no header; bypass refused in production.
- **Demo:** open the bot, tap the menu, Mini App shows "Hi, <first name>" from `/me`.

### Task 3: LLM provider with KeyPool (~1.5h) [DONE, on main]
- **Objective:** one Gemini layer that rotates keys, used by everything after.
- **Built (`apps/api/src/ai/`):**
  - `KeyPool`: round-robin; a key that hits its quota rests for `GEMINI_KEY_COOLDOWN_MS`, doubling on each repeat up to 30 minutes (or Google's own retry hint if longer); a key Google rejects is dropped until restart. Keys never appear in logs, events or error messages.
  - `classifyError`: quota (429), rejected key (invalid, revoked, 401/403), temporary (timeout, overload, 5xx), request error (4xx such as an unknown model), and unknown (our own bugs, passed through).
  - `GeminiProvider` (`generateStructured`, `chatWithTools`, `embed`, `listModels`). A call rotates to the next key on quota or rejection, retries once on a temporary failure, and raises request errors at once. Errors: `QuotaExhaustedError`, `KeysRejectedError`, `LLMTransientError`, `LLMInvalidOutputError` (with `issues` for a retry prompt), `LLMRequestError`.
  - `chatWithTools` is one model turn. The caller (Task 9) owns the tool loop and its 3-call limit. Gemini 3 "thought signatures" are kept on tool calls and sent back.
  - `embed(texts, {role})` frames text the way each embedding model needs (`taskType` for `gemini-embedding-001`; text prefixes and one `Content` per text for `gemini-embedding-2`), asks for 768 dimensions and normalises. Documents and queries must both go through it.
  - Config in `ai/llmConfig.ts` (also part of `config.ts`). Chat and ingest keys are separate, with no fallback between them.
  - `npm run llm:models`, `npm run llm:ping [-- --full | --demo-bad-key | --role=ingest]`.
- **Embedding model (decided):** `gemini-embedding-2`, 768 dimensions, the same on both sides. Listings are framed `title: none | text: <text>` and queries `task: search result | query: <text>`; this model takes no task type. On the first 106 real listings, matching framing on both sides gave 5/5 and 4/5 correct results on the gaming and Amharic-brand test queries, against 4/5 and 1/5 with plain text. The rules live in `apps/api/src/ai/embedding.ts` and `apps/ingest/src/framing.ts` and must stay identical.
- **Free-tier note:** Gemini's free quota is per Google project, not per key. Keys from one project share a quota, so use one project per key.
- **Tests (fake client, 62 + 6 config):** round-robin; 429 pauses and moves on; `QuotaExhaustedError` when all are paused; recovery after the cooldown (fake clock); rejected keys; one retry on a temporary failure; JSON output, tool calls and embeddings; secrets redacted.
- **Demo:** `llm:ping -- --demo-bad-key` logs the bad key being rejected and skipped, then returns a reply.

### Task 4: Telegram collector and redaction (~2h) [Teammate: apps/ingest] [DONE, on main]
- **Objective:** real posts stored, contacts removed, no duplicates.
- **Guidance:** `scrapers/telegram.ts` fetches `t.me/s/<channel>`, parses with Cheerio, pages back with `?before=<id>` up to `MAX_PAGES`. `redact(text)` covers Ethiopian phone formats (`+2519…`, `09…`, `07…`, with spaces/dashes), `@handles`, personal `t.me/` links. Upsert by `url`. try/catch per channel.
- **Tests:** parser on saved (redacted) HTML fixtures; redaction on phone formats, Amharic text, and prices that look like numbers ("45,000" must survive); re-run inserts 0 rows.
- **Demo:** `npm run collect` stores 30+ posts; second run reports 0 new; grep for phone patterns in `raw_posts` finds nothing.
- **Built (`apps/ingest/`):** `sources/telegram.ts` (pages back by `?before=<id>` to `lookbackDays`; retries network errors, 5xx and 429 with growing waits; a failed channel gets a second try after the others; a private or missing channel is not retried), `collect.ts` (`added`, `edited`, `unchanged`; one bad post or channel never stops the run), `redact.ts`. Channels and limits are in `ingest.config.json` (now `dagilaptop` and `natComputers`, 90 days, at most 150 pages). Fixtures: `real-posts.json` (34 redacted real posts).
- **Checked on the test database (25 Dec):** 142 posts from two channels, no phone number or `@handle` left in `text_redacted`, `seller_claims`, `location` or `warranty`.

> **Checkpoint, Thursday 20:00:** tasks 1 to 4, plus extraction from Task 5 started.

### Task 5: Extraction and validation (~2.5h) [Teammate: apps/ingest] [DONE, on main]
- **Objective:** `pending` posts become validated items or get a clear status.
- **Guidance:** prompt in `prompts/extract.ts` with the post wrapped as data. Zod schema with `is_listing` and `items[]`, nullable fields, category-specific specs. Plausibility checks as in Flow 0 step 6; "negotiable" = null price plus a flag. Retry once with the Zod error, then `failed` with `error`. Quota leaves `pending`. Throttle with `INGEST_DELAY_MS`.
- **Tests (fake LLM):** single item, multiple items, not a listing, missing price, hidden instruction, invalid then valid, invalid twice.
- **Demo:** `npm run extract`; `npm run extract:review` prints 20 records next to source text; check by hand and log mistakes in `AI_LOG.md`.
- **Built:** `extract.ts`, `grounding.ts`, `prompts/extract.ts`, `process.ts`. Beyond the plan: the answer is checked against the post's own text (a price or spec that is not there is rejected or dropped; "new" or "used" is kept only when the post says so; a location only when its words are in the post). Five posts per request (`postsPerRequest`). Retry rounds with growing waits; a per-minute limit waits as long as Gemini asks; a daily limit stops extraction and leaves the rest `pending`. Plausibility limits exist for phones and TVs too. Ten real mistakes are in `AI_LOG.md`.
- **Result on the test database:** 130 extracted, 12 skipped, 0 failed of 142 posts.

### Task 6: Normalize, dedupe and save listings (~1.5h) [Teammate: apps/ingest] [DONE, on main]
- **Objective:** clean `products`, `listings`, `stores`.
- **Guidance:** `identityKey(item)` lowercases, strips spaces, makes model names consistent ("840g5" → "elitebook 840 g5"). Dedupe rule from Flow 0 step 7 (`apps/ingest/CONTRACT.md`). `store_id` only from a configured shop-channel list. SOLD only when the post says so. One transaction per post.
- **Tests:** identity key variants match; repost updates instead of inserting; same seller with a new price updates the row and keeps the old price in `price_history`; different seller inserts; an older post never overwrites a newer one; "sold" post sets SOLD.
- **Demo:** `npm run pipeline` fills `listings`; running twice keeps the count.
- **Built:** `normalize.ts`, `save.ts`. When in doubt two keys stay apart, so one laptop can get two product keys: one post gives the exact CPU (`i5-8350u`), another only the generation (`i5 gen 8`). Search must not assume one product per model. A post that names the same product and condition twice gives one listing. `retireDroppedOffers` marks listings an edited post no longer offers as `SOLD` or `UNAVAILABLE`. Stores come only from `storeName` in `ingest.config.json`; both channels have none, so `store_id` is null for every listing.
- **Result on the test database:** 106 listings across 104 products, 6 with a price history, 1 `SOLD`.

### Task 7: Embeddings (~1h) [Teammate: apps/ingest] [DONE, on main]
- **Objective:** every listing has a vector.
- **Guidance:** `buildEmbeddingText(listing)` from normalized fields. Batch-embed via the ingest key pool, write with raw SQL, record `embedding_model`. HNSW index. Failures keep null embedding.
- **Tests:** embedding text stable, no seller contacts, null specs left out.
- **Demo:** `npm run embed`, then `npm run search:debug "laptop for design"` prints closest listings.
- **Built:** `embed.ts`, `framing.ts`. `npm run embed -- --all` clears every vector and makes them again; use it whenever the framing changes, because the model name stays the same. `search:debug` is a vector-only check: it has no budget, availability or freshness handling, so it is not the product search.
- **HNSW index: not created, on purpose.** At a few thousand rows an exact scan is fast and always correct, while an approximate index combined with filters can return fewer rows than asked for. Revisit only if the table grows past about 10,000 rows.
- **Checked on the test database:** 106 of 106 listings have a 768-dimension vector under `gemini-embedding-2`, made with the document framing.

### Task 8: Search service and `GET /listings` (~2h) [DONE, branch feat/api-search]
- **Objective:** one tested search for chat and browse.
- **Guidance:** `searchListings({category, budget_min, budget_max, condition[], min_ram_gb, min_storage_gb, brand, query}, limit)`. SQL filters first, availability ACTIVE or UNKNOWN, non-null price when a budget is set. With a query, embed it with `provider.embed([query], {role: "query"})` and rank by `0.8·similarity + 0.2·freshness`, using cosine distance and only rows whose `embedding_model` equals `GEMINI_EMBED_MODEL`. Without embeddings, sort by freshness. `freshnessLabel(postedAt)`: 0-7 recent, 8-30 confirm price, >30 possibly outdated, none unknown. `GET /listings` public, Zod-validated. Cards never include `seller_key`; the link is the raw post's `url`.
- **What the first real data shows (test database, 25 Dec, 106 listings):**
  - Condition is `UNKNOWN` for 100 of 106, because shops rarely write "new" or "used".
  - 21 listings have no price. Among the rest, the lowest price is 43,500 ETB, the median 92,500 and the highest 309,999. Of 85 priced active listings, 7 cost 60,000 or less and 40 cost 90,000 or less.
  - 71 of 106 posts are older than 30 days, so most cards say "possibly outdated".
  - No listing has a store.
  - Similarity scores sit close together (top results within a few hundredths), so spec filters have to do the real work.
- **Decisions (change if you disagree):**
  - A `condition` filter lets `UNKNOWN` listings through; otherwise "used or new" matches almost nothing.
  - `min_ram_gb` and `min_storage_gb` exclude listings that do not state the spec. The search also returns how many were excluded for that, so the chat can say so. A missing key in `specs` means unknown.
  - Read spec numbers from `specs` only after checking that the value is a number.
  - `GET /listings` takes filters only (category, budget, condition, brand, RAM, storage). Free text goes through the chat, because it spends a Gemini call and the route is public.
  - Listings without a vector rank after embedded ones, by freshness.
  - Freshness for ranking falls linearly from 1 to 0 over 90 days. Keep the 0.8 and 0.2 weights as named constants and tune them on real data.
  - Show every offer; do not group by product yet, because one laptop can have two product keys.
  - In production, leave out rows whose source is `seed`.
  - No HNSW index (see Task 7).
- **Tests (seeded test DB):** nothing over budget; similarity never overrides filters; works with null embeddings; freshness boundaries correct (7, 8, 30 and 31 days); `SOLD` and `UNAVAILABLE` excluded; `UNKNOWN` condition passes a condition filter; a listing with a different `embedding_model` is not ranked by similarity; no `seller_key` in the response; bad input gives 400.
- **Demo:** `curl "/listings?category=laptop&budget_max=90000"` returns cards with labels. Test budgets must be realistic for this data: below 43,500 nothing matches, which is a good check of the "nothing found" path.
- **Built (`apps/api/src/search/`, `routes/listings.ts`):**
  - `filters.ts`: one Zod schema for every search input, for the route now and the chat tool in Task 9. `condition` can only be NEW, USED or REFURBISHED (UNKNOWN means "not stated", so nobody asks for it). `limit` is at most 50, `offset` at most 1000.
  - `searchListings.ts`: the filters are applied in SQL with typed placeholders, so a value is never pasted into the SQL. Every filter decision above is implemented as written. With a question, the 300 closest matching listings are ranked in code. A question that cannot be embedded (no keys, quota, timeout, wrong size) falls back to newest-first and says why in `meta.rankingNote`; a bug is not hidden.
  - `ranking.ts`: relevance is stretched to 0..1 across the candidates before `0.8·relevance + 0.2·freshness`, because raw similarities differ by hundredths and would otherwise let freshness decide. Listings without a usable vector come after all embedded ones, newest first.
  - `listingCard.ts`: the only shape a listing leaves the backend in. No `seller_key`, post text, embedding or price history.
  - `meta` in every response: `ranking` (`semantic` or `freshness`), `rankingNote`, `conditionNotStated` (how many matches do not state a condition), `hiddenBySpecUnknown` (how many were left out because they do not state RAM or storage). `include_unstated_specs=true` lets those through, only on the person's request.
  - Seed rows are left out when `NODE_ENV=production`.
  - `npm run search -- "<question>" --max 90000 --ram 16 ...` tries the search from the terminal.
- **Changed from the decisions above (please confirm):** `GET /listings` also takes `q` (free text). It is public without `q`; with `q` it needs the Telegram login and is limited to 20 questions per user per minute, so the AI cost stays protected. It lets the Mini App try ranked search before the chat exists. Removing it is a two-line change.
- **Temporary web preview (`apps/web/app/components/SearchPreview.tsx`):** a question box, category, max price, RAM, cards with freshness badges, "Show more", "Include them" for hidden listings. Task 10 replaces it.
- **Checked:** 101 new tests, most against a real Postgres with pgvector in memory (PGlite, the project's own migrations). Against Supabase's real 106 listings, inside a transaction that was rolled back, with real Gemini query embeddings: budgets, conditions, RAM and storage counts all matched, and "gaming laptop", the Amharic "ላፕቶፕ ለጨዋታ", "business laptop for office work" under 50,000 and "Apple laptop" all put the right kind of laptop first. In headless Chrome on the local web app: 12 of 12 checks of the preview passed.
### Task 9: `/chat` with Gemini tools (~3h) [DONE, branch feat/api-chat]
- **Objective:** Flow 2 working end to end through the API.
- **Guidance:** system prompt in `prompts/chat.ts`: ask only when category/budget truly unclear, one question at a time; label general advice; never state a listing fact a tool didn't return; on no match explain and ask before widening; reply in the user's language. Tools: `search_listings` (args Zod-checked, calls Task 8), `get_listing(id)`, `present_listings({picks:[{listing_id, reason}]})` max 5. Max 3 tool calls per turn. Keep only picks from this turn's search results. Save user/assistant messages, last filters as `conversations.requirements`, a `searches` row. Last 20 messages per turn. Per-user rate limit. Quota/failure: retry once, then `{reply: fallback, suggestBrowse: true}`. Response `{conversationId, reply, cards: ListingCard[]}` with cards loaded from DB.
- **Tests (scripted fake LLM):** vague message gets a question and no search; invented id dropped; empty search gives "not found" with no widened search; 4th tool call cut off; quota exhaustion gives fallback; user can't post to another user's conversation.
- **Demo:** curl: "laptop for coding" → budget question; "90k" → up to 5 cards under 90,000 ETB; "cheaper ones?" continues the same conversation.
- **Built (`apps/api/src/chat/`, `prompts/chat.ts`, `routes/chat.ts`):**
  - `POST /chat {conversationId?, message}` returns `{conversationId, messageId, reply, cards: (ListingCard & {reason})[], suggestBrowse}`. It needs the Telegram login. Limits: 5 messages per user per minute, messages up to 1000 characters.
  - Tools: `search_listings` (arguments checked by the same schema as `GET /listings`), `get_listing` (only for ids this conversation has seen), and `present_listings({message, picks})`, which ends the reply.
  - Guards in code:
    - At most 3 searches or lookups per reply; after that the model can only call `present_listings`.
    - A later search in the same reply may not be looser than the loosest one already made (budget, RAM, storage, a dropped category, brand or condition, unstated specs). It is refused with an explanation.
    - Picks are kept only if a search or an earlier card in this conversation returned them. At most 5, no repeats, no sold listings.
    - Card facts are re-read from the database.
  - Saved: the user's message first (kept even if Gemini fails), then the reply with `cards` (ids and reasons only), one `searches` row per search, and the last filters in `conversations.requirements`, in one transaction.
  - History: the last 20 messages. Earlier cards appear to the model as "[Shown as cards: 1. id 316: Lenovo ThinkPad T480S]", and the last search's filters are added to the system prompt, so follow-ups such as "cheaper", "only Lenovo" or "the second one" work.
  - Fallback: any Gemini failure (quota, rejected keys, timeout, a wrong model name, two empty answers) gives an honest reply in English or Amharic with `suggestBrowse: true`, never a 500. A bug of ours still fails loudly.
  - `toolChoice` was added to the LLM layer (`auto`, `none`, or `{only: [...]}`).
  - `npm run chat -- "message" [--conversation N] [--user ID] [--api live]` talks to the assistant locally, or through a deployed API.
- **Decisions:** blocking looser searches within one reply in code (not only in the prompt); the model may turn on "include unstated specs" only after the user agreed; 5 messages per user per minute; `q` stays on `GET /listings`.
- **Checked:** 81 new tests (scripted fake Gemini, real in-memory Postgres); breaking 6 guards on purpose made tests fail each time. Live with real Gemini (`gemini-3.5-flash-lite`) and the database the deployed app uses (448 listings): 19 of 19 scenario checks passed after three prompt fixes found by the live run (it asked two questions at once; it answered in Amharic to English; it widened "around 60k" to 55,000-65,000). See AI_LOG.md.

### Task 10: Chat UI with cards, and Browse tab (~3h) [DONE, branch feat/web-chat-ui]
- **Objective:** a first-time user completes the journey in Telegram.
- **Guidance:** chat thread, typing indicator, cards inside messages (name, key specs, price, condition, store if known, date, freshness badge, reason, unknowns, link). Links via Telegram `openLink`. Details sheet with full specs and seller questions. Browse tab with category and max-price filters on `/listings`. Telegram theme colors, mobile first.
- **Tests:** component test that null fields render "unknown"; manual run in Telegram on a phone.
- **Demo:** full conversation on a real phone; hand it to someone outside the team.
- **Built (`apps/web/`):**
  - Two tabs, both kept mounted so neither loses its state.
  - **Chat:** example prompts when the thread is empty, a typing indicator (it changes to "Still working on it…" after 8 seconds), and cards inside the reply with the AI's reason.
    - A failed message gets Retry. Outside Telegram it says chat needs Telegram, and there is an "Open Browse" button when `suggestBrowse` is set.
    - "New chat". The thread survives a reload within the session (sessionStorage).
  - **Browse:** category, max price, RAM, an optional "what for?" text, "Show more", and "Include them" for listings that don't state their RAM. Outside Telegram the text is dropped with a notice and the filters still work.
  - **Card:** name, freshness badge, price, key specs, condition, location, shop, age and source.
    - "Not stated: ..." for missing essential specs, so each missing fact is said only once.
    - The reason (chat only) sits apart from the facts, with a note that reasons are written by AI.
    - "Details" and "Open post". Telegram links open inside Telegram, other sites via `openLink`.
  - **Details sheet:** every usual spec, with "not stated" where missing. Price, condition, location, warranty, shop, post date, last seen and source. "The seller says" (marked as not checked), questions to ask the seller (built from what the advert leaves out, no AI), and a disclaimer. Closes with Telegram's back button, Escape or ✕.
  - Telegram theme colours (light and dark). English and Amharic interface text, chosen from the Telegram language, with a toggle. Every text is in `lib/i18n.ts`.
  - The chat prompt now says seller claims must be marked as claims in reasons.
- **Checked:** 30 web tests (formatting rules, rendered card and sheet; every missing fact shows as "not stated"; advert text is escaped). In headless Chrome at phone size against the real database and Gemini, 31 of 31 checks passed: inside Telegram (English, light), Amharic and dark theme, and outside Telegram.

> **Checkpoint, Friday 08:00:** tasks 5 to 10.

### Task 11: History (~1h) [DONE, branch feat/history]
- **Objective:** users reopen past chats.
- **Guidance:** `GET /history` lists the user's conversations (first message, date); `GET /history/:id` returns messages plus cards. History tab; opening a conversation continues it.
- **Tests:** user A never sees user B's conversations; 404 for another user's id.
- **Demo:** chat, close, reopen, continue from History.
- **Built:**
  - `GET /history?limit=20&offset=0` returns `{conversations: [{id, title, lastMessage, messageCount, createdAt, updatedAt}], total}`, most recently used first, only conversations that have messages. The title is the first thing the user wrote, shortened to 80 characters.
  - `GET /history/:id` returns `{id, createdAt, updatedAt, messages: [{id, role, text, cards, createdAt}]}`, up to 200 messages. Card facts are re-read from the database; a listing that has sold since is kept and marked `available: false`.
  - Both need the Telegram login and are scoped to the caller. Another user's id answers 404, exactly like a missing one. Limit: 60 requests per user per minute; a bad id or paging gives 400.
  - Mini App: a History tab that reloads each time it is opened. Each item shows the title, the last message, "Today 11:32" / "Yesterday" / a date, and the message count. Tapping one opens it in Chat with a "continuing an earlier chat" note, and the next message continues the same conversation on the server. Old cards whose listing has sold are dimmed and marked "No longer available". Outside Telegram it explains that it needs Telegram.
  - The thread code moved to `apps/web/lib/thread.ts`.
- **Checked:** 11 API tests (real in-memory Postgres; making either query ignore the owner makes a test fail) and 6 web tests. In headless Chrome with the real database and Gemini, 16 of 16 checks passed: chat, close, reopen, open from History, all messages and cards back, continue in the same conversation (6 messages, still one), a second user sees nothing and gets 404 for the first user's id, and outside Telegram.

### Task 12: Amharic check (~1.5h) [DONE, branch feat/amharic-eval]
- **Objective:** measured Amharic support.
- **Guidance:** `npm run eval:chat` runs 20 messages (Amharic script, Latin-letter Amharic, mixed, "negotiable", non-electronics, hidden instruction) through the real `/chat` service. Improve prompts; record pass/fail in `AI_LOG.md`.
- **Tests:** the eval script; save its output.
- **Demo:** eval summary plus a live Amharic chat in Telegram.
- **Built:**
  - `src/eval/chatEval.ts`: 19 cases, 21 messages. They cover Amharic script, Amharic numbers ("ሰማንያ ሺህ", "80 ሺ"), Amharic brand names ("ሌኖቮ", "ኤችፒ"), Latin-letter Amharic, mixed language, negotiable, non-electronics, two hidden instructions, a two-message follow-up ("ከዚህ የረከሰ አለ?") and an English control.
  - Automatic checks on every message:
    - reply script;
    - no letters of another script;
    - asks or searches as expected;
    - `budget_max` exactly the user's number, with no `budget_min` added;
    - brand, RAM and category of every search;
    - every card at or under the budget;
    - a minimum or exact card count;
    - patterns the reply must or must not contain (no prompt leak).
  - The checks are unit-tested.
  - `src/scripts/eval-chat.ts` (`npm run eval:chat [-- --only id1,id2 --delay ms]`) runs the cases through the real chat service, Gemini and `DATABASE_URL`, as Telegram user 900000001. It records every tool call and the filters each search ran, and writes `apps/api/eval/reports/chat-eval-<time>.md` and `.json`. It stops after 2 errors in a row.
  - Fixes from the runs (AI_LOG 16 to 21):
    - Latin-letter Amharic is answered in Ethiopic script.
    - A negotiable request gets an honest answer.
    - A text-only answer after a successful search is asked again with only `present_listings` allowed.
    - Letters of other scripts trigger one rewrite, then the broken words are removed.
    - A brand in Ethiopic letters is refused by the tool schema.
- **Results (Prisma database, 449 listings, `gemini-3.5-flash-lite`):**

  | Run | Passed | What changed before it |
  |---|---|---|
  | 1 (baseline) | 20/21, but a native speaker found garbled Latin-letter Amharic and stray letters the checks missed | none |
  | 2 | 18/21 | Latin-letter Amharic gets Ethiopic replies; negotiable rule; stricter checks (stray letters, negotiable) |
  | 3 | 21/21 | text-only answer after a search is sent back for cards |
  | 4 | 19/21 | stray-letter rewrite (the failures were Arabic letters in card reasons) |
  | 5 (final) | **21/21** | broken words removed after one rewrite, also in reasons |

  The final run used 41 model calls, about 9 s per message. There was one more run, which lost the database connection (DNS) after 12 messages; it is kept in the reports folder.
- **Not verified:** a live Amharic chat inside Telegram on a phone after these changes. The spelling and naturalness of the Amharic text and of `apps/web/lib/i18n.ts` still need a native speaker's review. Results vary between runs, because the model is not deterministic.

### Task 13: Compare (~1h) [branch feat/chat-compare]
- **Objective:** in chat, the user asks to compare two or more listings already shown ("compare the Lenovo and the HP") and gets a clear answer on which is better for them and why.
- **Guidance:** add a `compare_listings(ids)` tool to chat. It takes 2 to 5 listing ids from this conversation and returns their facts from the database. The reply compares price and key specs, marks missing facts as unknown, and picks the better one for the user's stated use. No separate Compare screen, no `/compare` route, no pasted adverts.
- **Tests:** fewer than 2 or more than 5 ids rejected; an id not shown in this conversation rejected; missing fields shown as unknown, not guessed.
- **Demo:** ask for laptops, then "compare the Lenovo and the HP", and get a comparison and verdict.
- **Built:**
  - `compare_listings({listing_ids})` in `apps/api/src/chat/tools.ts`, run in `chatService.ts`. It refuses fewer than 2, more than 5, the same id twice, and ids this conversation has not seen. Facts are re-read from the database. Each listing comes with `available` and `not_stated` (price, condition, the category's key specs, post date); missing specs also appear as "not stated" next to that listing's own specs. It counts as one of the 3 lookups per reply.
  - The compared listings are shown as cards: a text-only answer after a comparison is asked again with only `present_listings` allowed. A sold listing is named as sold and never shown.
  - Prompt rule 9: compare the facts that differ, call gaps unknown, give a verdict for the user's use (value for money if none given), end with questions for the seller. A comparison may be longer than four sentences.
  - "The Lenovo" with two Lenovo cards: the model compares the first one shown and names the models it compared. Asking which one was tried first, but Gemini compared anyway in 4 of 4 live runs.
- **Checked:** 6 new tests in `chatService.db.test.ts` (all 322 API tests pass). Live with Gemini on the test database: English, Amharic and "compare 1, 2 and 3" all called `compare_listings`, showed the compared cards, named unknown screen size, GPU and condition, and picked the ThinkPad T480S for programming.

> **Checkpoint, Friday 14:00:** tasks 11 to 13; record the first video.

### Task 14: Scheduling, more sources, phones and TVs (stretch)
- **Objective:** wider and fresher data without breaking anything.
- **Guidance:** node-cron every 6 hours behind `ENABLE_CRON`. More channels in config; phone and TV spec schemas. Re-run all tests and both eval scripts.
- **Demo:** a phone query returns phone cards and laptop tests still pass.
- **Status (v1):** phones, TVs and `yawkalmobile` stay on `feat/phones` and are not in v1. `node-cron` is not used: a free Render instance sleeps after 15 minutes without incoming requests, so an in-process timer does not run reliably. Task 14.1 replaces it.

### Task 14.1: Addiyon laptops in main, and a scheduled refresh on Render (v1, laptops only)
- **Objective:** keep the demo data fresh from the sources already in the database (Telegram `dagilaptop`, `natComputers`, and Addiyon), laptops only, on the free Render plan.
- **Part A, Addiyon into main [DONE, branch feat/addiyon-laptops]:** `feat/phones` merged only up to `10f418e`, the last commit before any phone code. Brings the shared page fetcher (`sources/http.ts`), the polite site reader (`sources/site.ts`, `robots.ts`: robots.txt first, one request at a time, stops at a bot check), the Addiyon laptop collector, and the fix that keeps a screen size or graphics card on a product only while every advert agrees. The Foyat and Dagi website collectors come with it but stay off (left out of `sites` in `ingest.config.json`). Config: `categories: ["LAPTOP"]`, `sites.addiyon.maxListings: 200`, the two Telegram channels. Left out on purpose: sold replies (`4ae6838`), newer seller claims replacing older ones (`ca257b1`), "Addis Ababa" not counting as new (`413ffd5`).
- **Part A checks:** typecheck, all unit tests (API 322, ingest 197, web 36) and build pass. Before the first run on the demo database: back up `products`, `listings`, `raw_posts`; one `npm run pipeline` must report the existing Addiyon adverts as already saved. If it wants to read hundreds again, stop: `SELLER_KEY_SALT` or the text format differs from the data.
- **Part A, not done:** the 34 ingest database tests (`*.db.test.ts`) were not run on main, because no throwaway Postgres was available. The real run covered saving posts, the "already saved" lookup, listings and embeddings; not covered: older posts not overwriting newer ones, edited adverts becoming unavailable, the new product-specs rule with a disagreeing advert, reconnecting after a lost connection. Run them when a test database exists.
- **Part A, first real run (25 Dec, demo database):** salt checked first (3 of 3 live Addiyon seller keys matched). 168 posts read, Addiyon "200 listed, 178 already saved, 22 read", 26 new posts extracted, 24 new and 2 updated listings, all embedded, nothing left. 10 min 40 s, mostly Gemini 503 retries. Backup before the run: `~/db-backups/before-task14.1-20261225-1706.dump`.
- **Part B, trigger on Render [DONE, branch feat/api-ingest-trigger]:** `POST /internal/ingest` with an `X-Ingest-Secret` header (`INGEST_SECRET`, compared as SHA-256 digests with `timingSafeEqual`) answers 202 and starts `npm run pipeline -w apps/ingest` as a child process in its own process group (stopped after `INGEST_TIMEOUT_MIN`, 45); 409 while a run is going; 401 without the secret; the routes do not exist without `INGEST_SECRET`. The child gets only the ingestion variables, never `BOT_TOKEN` or the chat keys. Changed from the plan: no Postgres advisory lock. One Render instance runs the API, so the in-memory flag is enough, and a session lock is not reliable through a connection pooler. Code: `apps/api/src/ingest/ingestRunner.ts`, `apps/api/src/routes/internalIngest.ts`; 19 tests. `GET /internal/ingest/status` (same secret) returns running, start time, exit code and the last `run finished` line. Render gets `INGEST_SECRET`, `GEMINI_INGEST_KEYS` (never the chat keys), `GEMINI_EXTRACT_MODEL`, `GEMINI_EMBED_MODEL` and the same `SELLER_KEY_SALT` as the existing data. Tests: 401, 202, 409, status shape, with a fake child process.
- **Part B, tested on Render (25 Dec, 17:58):** no or wrong secret 401 on both routes; trigger 202, a second trigger 409; `/health` (0.5 s) and `/listings` (1.7 s) kept answering during the run. The run finished in 3 min 9 s with exit code 0: Telegram 77 + 69 posts, Addiyon "200 listed, 200 already saved", nothing left. So Render reaches Telegram and Addiyon without a bot check. Not yet shown: the salt on Render (it only matters when a new Addiyon advert is saved) and the run's memory use.
- **Part C, schedule:** cron-job.org calls `GET /health` every 10 minutes (Render counts only incoming traffic; Gemini and database calls do not keep it awake) and `POST /internal/ingest` every 6 hours (timezone Addis). README section and `.env.example` updated.
  - Job 1 "keep API awake": `GET https://dev-fest-hackathon.onrender.com/health`, every 10 minutes, timeout 30 s. A failure here means the API is down.
  - Job 2 "refresh listings": `POST https://dev-fest-hackathon.onrender.com/internal/ingest`, header `X-Ingest-Secret: <INGEST_SECRET>`, at 02:00, 08:00, 14:00 and 20:00 Africa/Addis_Ababa. 202 is success. 409 means the previous run is still going, which is fine; 401 means the secret in the job and on Render differ.
  - Check a run: `GET /internal/ingest/status` with the same header, or `[ingest]` lines in the Render log.
  - Whoever can open the cron-job.org account can start runs and spend the ingest quota. To change the secret, change `INGEST_SECRET` on Render and in job 2 together.
- **Known v1 limits:** a run that is cut by a restart continues on the next one. Render may suspend a free service with unusually high outgoing traffic, so do not raise `maxListings` or add many channels. One service awake all month uses about 744 of the 750 free hours.
- **Demo:** trigger a run, show the status endpoint and the `run finished` line, then a laptop search that includes an advert from that run.

### Task 15: Hardening and submission (Friday 18:00 to 20:00)
- **Objective:** demo-ready submission.
- **Guidance:** test an unavailable source, all Gemini keys failing (fallback appears), strange input. Scan for secrets. Keep the Render API awake. 2-minute video and one-page description, including the request diagram and an AI_LOG entry.
- **Demo:** every item on the product_and_steps.md Part 4 checklist ticked.

## Who does what
| Task | Owner |
|---|---|
| 1 Repo and schema, 2 Auth and bot, 3 LLM provider and KeyPool | Backend and frontend owner |
| 4 Collector and redaction, 5 Extraction, 6 Normalize and dedupe, 7 Embeddings | Ingestion teammate (`apps/ingest`) |
| 8 Search and `/listings`, 9 `/chat`, 10 Chat UI and Browse, 11 History, 12 Amharic, 13 Compare | Backend and frontend owner |
| 14 More sources, phones, TVs, scheduling | Ingestion teammate (sources), backend owner (`ENABLE_CRON` wiring if needed) |
| 14.1 Addiyon in main, Render-triggered refresh (laptops) | Backend owner (Part A done without the teammate, he reviews `apps/ingest` changes later) |
| 15 Hardening and submission | Both |

Tasks 1 to 7 are done and merged. The two sides meet only in the database. Details, ownership of folders and the git workflow: `TEAM.md`.

## Databases
- **Testing now:** search, chat and the UI are tested against the ingestion teammate's database (106 real listings, vectors already made). Tests that write use a separate database; never run `db:seed` against a database used for demos.
- **Showcase and production:** Supabase. The ingestion pipeline runs there once the app works. Both databases have the same two migrations, so the switch is only `DATABASE_URL`. Run it early: the extraction model allows about 500 requests a day on the free tier, about one per post, and every listing is embedded again.
- Credentials are shared privately and rotated after the hackathon. Never put them in the repo, the docs or the logs.

## If you fall behind
Drop in this order: Task 14, then Task 11, then the Compare screen (keep the chat `compare_listings` tool). Never drop auth on `/chat`.

## Open items
- Gemini models are chosen: `gemini-3.5-flash-lite` for chat and extraction, `gemini-embedding-2` for embeddings. Free-tier limits for `gemini-embedding-2` are not checked; run `npm run llm:ping -- --full`.
- The embedding framing exists in two places (`apps/api/src/ai/embedding.ts` and `apps/ingest/src/framing.ts`). Keep them identical; a test on each side with the same example strings would catch drift.
- Condition and prices are often missing in real posts. Decide with real queries how the chat explains this to the user.
- Any template or reused code (grammY, Mini App starter) to be recorded in the submission's "reused code" section.
