# dev-fest-hackathon

AI Electronics Shopping Assistant: a Telegram Mini App that recommends real Ethiopian electronics listings in English or Amharic. Design: `architecture.md`. Plan: `implementation_plan.md`. Who does what and the git workflow: `TEAM.md`. Scraping and ingestion: `apps/ingest/README.md`.

## Setup

Requires Node 20.19+ and a Supabase project (pgvector is available there by default).

```bash
npm install                        # also generates the Prisma client
cp .env.example apps/api/.env      # fill in DATABASE_URL and DIRECT_URL from Supabase
npm run db:migrate                 # applies apps/api/prisma/migrations (uses DIRECT_URL)
npm run db:check                   # pgvector enabled, 8/8 tables present
npm run dev                        # API on :4000, web on :3000
curl localhost:4000/health         # {"status":"ok"}
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API and web together (`dev:api`, `dev:web` for one) |
| `npm test` | API and ingest tests (Vitest) |
| `npm run typecheck` | Strict TypeScript check of the API and ingest |
| `npm run db:seed` | Dev only: insert fake listings into your dev database |
| `npm run ingest` | Run the ingestion entry point (`apps/ingest`) |
| `npm run build` | Production build of both apps |
| `npm run db:migrate` / `db:status` / `db:check` | Apply migrations / show status / verify tables |

Change the schema by editing `apps/api/prisma/schema.prisma`, then create a new migration folder (never edit an applied one).
