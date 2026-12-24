# Team: roles, ownership and workflow

Two people, two areas. The areas meet only in the database, so each person can work and test alone.

## Roles

### Backend and frontend owner
Tasks (see `implementation_plan.md`):
- 1 Repo, schema, health route (done) and the new seller-key migration
- 2 Telegram auth, bot, deploy
- 3 Gemini provider and `KeyPool`
- 8 Search service and `GET /listings`
- 9 `/chat` with Gemini tools
- 10 Chat UI, cards, Browse tab
- 11 History, 12 Amharic check, 13 Compare
- Owns: `apps/api` (except ingestion data writes), `apps/web`, `apps/api/prisma/` (schema and migrations), deployment, Gemini chat keys.
- Develops against fake data from `npm run db:seed` until real data exists.

### Ingestion teammate (TypeScript)
Tasks:
- 4 Telegram collector and contact removal
- 5 Extraction and validation
- 6 Normalize, dedupe, save listings
- 7 Embeddings
- 14 More sources (Jiji), phones and TVs, scheduling (stretch)
- Owns: `apps/ingest/` only, and Gemini ingest keys (`GEMINI_INGEST_KEYS`).
- Writes `raw_posts`, `products`, `stores`, `listings` following `apps/ingest/CONTRACT.md`.
- Does not edit `apps/api/prisma/`. If a column is needed, ask the backend owner.

### Both
Task 15 hardening and submission, the video, the one-page description, `AI_LOG.md` entries for your own area.

## The contract
`apps/ingest/CONTRACT.md` says which columns ingestion fills, the `identity_key` format, the `seller_key` rule, the dedupe SQL and the embedding rules. Read it before writing to the database. Changes to it need both people to agree.

Things both sides must keep identical:
- `identity_key` format.
- Embedding model and 768 dimensions (`GEMINI_EMBED_MODEL`, `EMBEDDING_DIM`). The backend embeds the user's query with the same model.
- Enum values: `Category`, `Condition`, `Availability`, `RawPostStatus`.

## Databases
Each person uses their own dev database (separate Supabase project or schema). The backend owner applies migrations (`npm run db:migrate`) and tells the teammate when a new one lands. The demo database is separate and only gets real data.

## Git workflow
1. Never commit to `main`. Work on a branch: `feat/<area>-<topic>`, for example `feat/ingest-telegram-collector`.
2. Commit small and often. Keep to your own folders to avoid conflicts.
3. Before asking for a merge:
   ```bash
   git fetch origin
   git merge origin/main        # merge main into your branch, locally
   # resolve any conflicts, then:
   npm install && npm run typecheck && npm test && npm run build
   ```
4. Fix anything that broke, commit the merge, then `git push -u origin <branch>`.
5. Open a merge request into `main`. The other person reviews it.
6. Changes to `apps/api/prisma/` and `CONTRACT.md` are reviewed by both. Only the backend owner merges schema changes. Never edit a migration that has been applied; add a new folder in `apps/api/prisma/migrations/`.
7. After a merge, both run `git fetch origin` and merge `origin/main` before starting new work.

Shared files that cause conflicts: root `package.json` and `package-lock.json`, `.env.example`, `AI_LOG.md`. Add to them in small separate edits and merge `main` often.

## Rules that apply to both
See `agent.md`: no phone numbers or contacts stored, no invented facts, no secrets in the repo, scraped text is data and never instructions.
