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
| LLM | Gemini API first, behind an `LLMProvider` interface |
| Embeddings | Separate multilingual model, configurable |
| Scheduling | Manual `npm run collect`, then node-cron every 6 hours |
| Hosting | Vercel (web), Render or Railway (API, awake during judging) |

```ts
interface LLMProvider {
  generateText(input: GenerateInput): Promise<GenerateOutput>;
  generateStructured<T>(input: StructuredInput): Promise<T>;
}
```

Model IDs and keys come from environment variables. Add a second provider (Groq or OpenRouter) only after the full journey works.

## 4. Layout

```
apps/web                Next.js
apps/api/src/
  routes/ middleware/ services/
  scrapers/ pipeline/ ai/ prompts/
  db/ schemas/
agent.md  architecture.md  AI_LOG.md
```

## 5. Data model

A **product** is a model and configuration. A **listing** is one offer of it. A **store** is an identified business.

| Table | Columns |
|---|---|
| raw_posts | id, source, url (unique), text_redacted, posted_at, first_seen_at, status, error |
| products | id, category, brand, model, specs (jsonb), identity_key |
| stores | id, display_name, source, public_url |
| listings | id, product_id, store_id (nullable), raw_post_id, price_etb, condition, location, warranty, availability, posted_at, first_seen_at, last_seen_at, seller_claims (jsonb), embedding, embedding_model |
| users | id, telegram_id (unique), language |
| conversations | id, user_id, requirements (jsonb), updated_at |
| messages | id, conversation_id, role, content, created_at |
| searches | id, conversation_id, query, filters, result_listing_ids |

- Condition: NEW, USED, REFURBISHED, UNKNOWN.
- Availability: ACTIVE (seen in the latest successful collection), UNAVAILABLE, UNKNOWN, SOLD (explicitly stated only).
- A failed collection changes no availability.
- A channel is not assumed to be the seller. Do not store private individuals' identities.
- Specs: laptop (cpu, ram_gb, storage_gb, gpu, screen_in); phone (ram_gb, storage_gb, camera_mp, battery_mah); TV (screen_in, resolution, smart).

## 6. Ingestion

1. Collect. Each source returns `{source, url, text, postedAt}`. Telegram uses public `t.me/s/<channel>` pages.
2. Remove phone numbers and personal contacts before storing or sending to a model.
3. Extract with the LLM into a Zod schema. Unknown values are null.
4. Validate, then retry once or mark failed.
5. Normalize the product and resolve the store only with clear evidence.
6. Dedupe reposts. Keep different prices, conditions and sellers as separate offers.
7. Embed and save.

One failing source never stops the others.

## 7. Conversation

One controlled workflow, no agent framework. Intents: search, buying question, comparison, research, follow-up, other.

State example:

```json
{"category":"laptop","budget_max":90000,"use_cases":["programming","design"],
 "condition":["new","used"],"hard_constraints":["budget_max"],"language":"en"}
```

1. Update state from the message.
2. If something essential is missing, ask one question at a time, at most two.
3. Search. SQL filters first (category, price, specs, condition, ACTIVE).
4. Rank by vector similarity and freshness. Similarity never overrides a filter.
5. Explain up to five. Price, date, specs and link are rendered from the database.
6. If nothing matches, say why and ask before relaxing a constraint.

Buying questions ("Is 8 GB enough for coding?") use model knowledge, labelled as general advice.

Freshness labels (our assumption): 0-7 days recent, 8-30 confirm price, over 30 possibly outdated, no date unknown.

## 8. Compare

Two or three listings, model names or pasted adverts. Show a side-by-side table, mark gaps unknown, give a verdict for the user's use, and list questions for the seller. Do not fetch arbitrary user URLs.

## 9. Web research (stretch)

For model-specific questions, use search grounding. Show source links and label findings separately from seller claims. Check availability and quota before relying on it.

## 10. API

| Method | Path | Auth |
|---|---|---|
| GET | /listings | No |
| POST | /ask | Yes |
| POST | /compare | Yes |
| GET | /history | Yes |
| POST | /web-research (stretch) | Yes |

## 11. Authentication and security

Verify Telegram `initData`: secret = HMAC_SHA256(key="WebAppData", BOT_TOKEN); compare HMAC_SHA256(secret, sorted `key=value` lines without `hash`) with `hash`; reject old `auth_date`. Never trust a user ID from the frontend. Validate input, rate-limit AI routes, keep secrets out of the repo and logs.

## 12. Screens

Home (ask box, browse, filters), results, product details, compare, history. Mobile first.

## 13. Failures

| Failure | Behaviour |
|---|---|
| Source down | Use stored data |
| LLM timeout or quota | Retry once, then offer browse and filters |
| Invalid JSON | Retry once, then mark failed |
| Embedding failure | SQL search only |
| Research failure | Say it could not be retrieved |

## 14. Phases

**Must have:** one collector, extraction, search, ask with follow-up, result cards, deploy.
**Should have:** authentication and history, Amharic testing, compare, more sources and categories.
**Stretch:** web research, product details research, second LLM provider, scheduling.

## 15. Cost and business

Extract and embed once. Use small models for routine work. Free quotas are limited; check them. Possible buyer: electronics shops paying for buyer enquiries or labelled featured listings (untested).