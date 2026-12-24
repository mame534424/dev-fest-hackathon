# apps/ingest: scraping and ingestion (TypeScript)

Collects public listings, cleans them and writes them to the database. The backend reads what you write. Rules and column details: [CONTRACT.md](./CONTRACT.md).

## Setup
```bash
npm install                                  # from the repo root
cp ../../.env.example .env                   # fill in DATABASE_URL, uncomment SELLER_KEY_SALT
npm test -w apps/ingest                      # from the repo root
npm run typecheck -w apps/ingest
npm run ingest                               # runs src/index.ts
```
Use your own dev database. Ask the backend owner to apply migrations (`npm run db:migrate`).

## What is here
| Path | What |
|---|---|
| `src/contract.ts` | Zod schemas for collected posts and extracted items, the `Collector` interface |
| `src/sellerKey.ts` | `telegramSellerKey()` and `hashedSellerKey()`, tested |
| `src/config.ts` | Validates ingest environment variables at startup |
| `src/sources/` | One file per source (`telegram.ts`, `jiji.ts`), each implementing `Collector` |
| `fixtures/` | Saved, redacted sample pages and expected output for tests |

## Your tasks (implementation_plan.md)
- **Task 4:** Telegram collector (Cheerio, `t.me/s/<channel>`, `?before=<id>` paging) and `redact()`.
- **Task 5:** extraction with Gemini JSON output, Zod validation, plausibility checks, statuses.
- **Task 6:** `identityKey()`, store resolution, the dedupe upsert from CONTRACT.md.
- **Task 7:** embeddings, written with raw SQL.
- **Task 14 (stretch):** more sources (Jiji), phones and TVs, scheduling.

## Needs from the backend owner
- Task 3 (Gemini provider and key pool) is shared. Until it exists, call `@google/genai` directly with `GEMINI_INGEST_KEYS`.
- Schema changes. Do not edit `apps/api/prisma/`.
