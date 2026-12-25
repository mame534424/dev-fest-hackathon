# dev-fest-hackathon

AI Electronics Shopping Assistant: a Telegram Mini App that recommends real Ethiopian electronics listings in English or Amharic. Design: `architecture.md`. Plan: `implementation_plan.md`. Who does what and the git workflow: `TEAM.md`. Scraping and ingestion: `apps/ingest/README.md`.

## Setup

Requires Node 20.19+ and a Supabase project (pgvector is available there by default).

```bash
npm install                        # also generates the Prisma client
cp .env.example .env               # repo root; fill in DATABASE_URL, DIRECT_URL, BOT_TOKEN
                                   # (apps/api/.env also works and wins if both exist)
npm run db:migrate                 # applies apps/api/prisma/migrations (uses DIRECT_URL)
npm run db:check                   # pgvector enabled, 8/8 tables present
npm run dev                        # API on :4000, web on :3000
curl localhost:4000/health         # {"status":"ok"}
```

For browser-only development without Telegram, set `DEV_AUTH_BYPASS=true` in `.env` (the API then acts as a fixed test user and refuses to start with this flag when `NODE_ENV=production`). Supabase's session pooler (port 5432) occasionally drops a connection with `P1001`; just run the command again.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API and web together (`dev:api`, `dev:web` for one) |
| `npm test` | API, ingest and web tests (Vitest) |
| `npm run typecheck` | Strict TypeScript check of the API and ingest |
| `npm run db:seed` | Dev only: insert fake listings into your dev database |
| `npm run ingest` | Run the ingestion entry point (`apps/ingest`) |
| `npm run build` | Production build of both apps |
| `npm run db:migrate` / `db:status` / `db:check` | Apply migrations / show status / verify tables |
| `npm run chat -- "laptop for coding"` | Talk to the assistant from the terminal (`--conversation <id>` to continue, `--api live` to go through the deployed API) |
| `npm run eval:chat` | Task 12 Amharic eval: 21 messages through the real chat, Gemini and database; report in `apps/api/eval/reports/` (`-- --only <case ids>`, `-- --delay <ms>`) |
| `npm run search -- "gaming laptop" --max 90000` | Try the listing search from the terminal (flags: `--category --min --max --condition --ram --storage --brand --include-unstated --limit --offset --json`) |
| `npm run llm:models` | List the Gemini models your keys can call (fill in `GEMINI_*_MODEL`) |
| `npm run llm:ping` | Check Gemini works. `-- --full` also tests JSON, tools and embeddings; `-- --demo-bad-key` shows key rotation |
| `npm run bot:webhook` | Register the Telegram webhook for the deployed API (`-- delete` removes it) |

Change the schema by editing `apps/api/prisma/schema.prisma`, then create a new migration folder (never edit an applied one).

## Telegram login, bot and deploy

Opening the Mini App is the login. Telegram gives the page signed `initData`; the page sends it as `Authorization: tma <initData>`; the API recomputes the signature with `BOT_TOKEN` and only then trusts the Telegram user id (`apps/api/src/auth/verifyInitData.ts`). `GET /me` returns the verified user. `GET /health` and `GET /listings` need no login.

### 1. Bot (once)
In Telegram, talk to @BotFather: `/newbot`, copy the token into `BOT_TOKEN`. The API sets the bot's menu button itself at startup, so nothing else is configured in BotFather.

### 2. API on Render
New Web Service from this repo, root directory = repo root.

| Setting | Value |
|---|---|
| Build command | `npm ci --include=dev && npm run build -w apps/api` |
| Start command | `npm run start -w apps/api` |
| Health check path | `/health` |
| `NODE_VERSION` | `22` |

Environment variables: `NODE_ENV=production`, `DATABASE_URL` (transaction pooler, port 6543), `BOT_TOKEN`, `WEB_ORIGIN` (your Vercel URL, no trailing slash), `BOT_MODE=webhook`, `MINI_APP_URL` (your Vercel URL), `API_PUBLIC_URL` (this service's URL), `TELEGRAM_WEBHOOK_SECRET` (random, 16+ characters). Render sets `PORT`. Do not set `DEV_AUTH_BYPASS`.

Apply migrations from your own machine against the same Supabase project: `npm run db:migrate`.

After the first deploy, register the webhook from your machine (with `API_PUBLIC_URL` and `TELEGRAM_WEBHOOK_SECRET` in your `.env`): `npm run bot:webhook`. To go back to local polling: `npm run bot:webhook -- delete`.

Free Render instances sleep when idle and take up to a minute to wake. Ping `/health` every 10 minutes (any uptime monitor) before and during judging.

### 3. Web on Vercel
Import the repo, set **Root Directory** to `apps/web`, and add `NEXT_PUBLIC_API_URL` (your Render URL). Redeploy after changing it, because it is baked in at build time.

### 4. Check it
Open your bot in Telegram, send `/start`, tap the button (or the menu button). The page shows "Hi, <your first name>". Opened in a normal browser it shows "Open this app from Telegram."

For local testing inside Telegram you need public HTTPS URLs for the web app and the API (for example `cloudflared tunnel --url http://localhost:3000`), then set `MINI_APP_URL`, `WEB_ORIGIN` and `NEXT_PUBLIC_API_URL` to those and use `BOT_MODE=polling`.

## Gemini (AI)

All model calls go through `apps/api/src/ai/` (`GeminiProvider`). Set `GEMINI_CHAT_KEYS` and `GEMINI_INGEST_KEYS` (comma-separated) in `.env`, then run `npm run llm:models` to pick the model names and `npm run llm:ping -- --full` to check everything. `.env.example` explains every setting.

- Keys rotate automatically: a key that hits its quota rests (60 s, doubling) and the call moves to the next key. Free-tier quota is per Google project, so create each key in a different project.
- To change a key, edit the variable (locally, or on Render) and restart the API.
- If every key is out of quota the provider throws `QuotaExhaustedError`; the chat (Task 9) turns that into a "try browsing" reply.

## Search (`GET /listings`)

One search serves Browse and, later, the chat (`apps/api/src/search/`). Filters are hard limits applied in SQL; a question only changes the order.

```bash
curl "$API/listings?category=laptop&budget_max=90000&min_ram_gb=16"          # public
curl -H "Authorization: tma <initData>" "$API/listings?q=gaming%20laptop"   # a question needs the Telegram login
```

Parameters: `category` (laptop, phone, tv), `budget_min`, `budget_max` (birr), `condition` (new, used, refurbished; comma-separated), `min_ram_gb`, `min_storage_gb`, `brand`, `include_unstated_specs`, `q`, `limit` (max 50), `offset`.

- A listing without a price never matches a budget.
- A `condition` filter also returns listings that do not state a condition (most do not); `meta.conditionNotStated` counts them.
- `min_ram_gb` / `min_storage_gb` leave out listings that do not state the spec; `meta.hiddenBySpecUnknown` counts them, and `include_unstated_specs=true` lets them through.
- With `q`, `meta.ranking` is `semantic`. If the question cannot be embedded (no keys, quota) the results come newest-first and `meta.rankingNote` says why.
- Sold and unavailable listings are never returned. The fake `db:seed` rows are left out in production.

## Chat (`POST /chat`)

```bash
curl -X POST "$API/chat" -H "Authorization: tma <initData>" -H "Content-Type: application/json" \
     -d '{"message": "I need a laptop for coding, 80k"}'
# -> {"conversationId": 12, "messageId": 40, "reply": "...", "cards": [ ...ListingCard + reason ], "suggestBrowse": false}
```

Send the returned `conversationId` with the next message to continue. Gemini (`GEMINI_CHAT_MODEL`, `GEMINI_CHAT_KEYS`) chooses when to ask, search and show; the server enforces the rules:

- Budget and other filters are hard limits in SQL. The assistant cannot widen a search by itself within a reply; it has to ask.
- Cards are only listings returned by a search in this conversation, re-read from the database (at most 5, never sold).
- At most 3 searches or lookups per reply. 5 messages per user per minute.
- If Gemini fails or is out of quota, the reply says so and `suggestBrowse` is `true`.

Quick test without the Mini App: `npm run chat -- "I need a laptop"`, then `npm run chat -- "90k" --conversation <id>`. Add `--api live` to test the deployed API.

## History (`GET /history`, `GET /history/:id`)

Both need the Telegram login and only return the caller's own conversations (another user's id is a 404).

```bash
curl -H "Authorization: tma <initData>" "$API/history?limit=20&offset=0"
curl -H "Authorization: tma <initData>" "$API/history/12"
```

In the Mini App, the History tab lists past chats; tapping one reopens it in Chat, and the next message continues the same conversation.
## Scheduled ingestion (`POST /internal/ingest`)
Fresh listings without a paid cron: an outside scheduler calls the API, and the API runs `npm run pipeline -w apps/ingest` (Telegram channels and Addiyon, laptops only) as a separate process. Only exists when `INGEST_SECRET` is set.
```bash
curl -X POST -H "X-Ingest-Secret: $INGEST_SECRET" "$API/internal/ingest"         # 202 started, 409 already running, 401 wrong secret
curl -H "X-Ingest-Secret: $INGEST_SECRET" "$API/internal/ingest/status"          # outcome, startedAt, finishedAt, exitCode, summary, tail
```
- One run at a time. A run still going after `INGEST_TIMEOUT_MIN` (45) is stopped; every step can be run again, so the next run continues where it stopped.
- The run gets only the database, the salt and the ingest keys, never `BOT_TOKEN` or the chat keys. Its output appears in the Render log with `[ingest]` in front.
- On Render add `INGEST_SECRET`, `SELLER_KEY_SALT` (the same value the existing data was made with), `GEMINI_INGEST_KEYS`, `GEMINI_EXTRACT_MODEL` and `GEMINI_EMBED_MODEL`.
- Schedule on cron-job.org (free): `GET /health` every 10 minutes and `POST /internal/ingest` with the header at 02:00, 08:00, 14:00 and 20:00 Addis time. For the ingest job, 202 is success, 409 means the last run is still going (fine), 401 means the secret differs from Render's. Exact job settings: Task 14.1 in `implementation_plan.md`. Render counts only incoming requests as activity; the run's own calls to Gemini and the database do not keep a free instance awake, and a run can take more than 15 minutes when Gemini is slow.
- A deploy or restart stops a run in progress. Do not push to `main` while one is going.
- Locally, `apps/ingest` reads only `apps/ingest/.env`; to run it with the root `.env`: `cd apps/ingest && npx tsx --env-file=../../.env src/index.ts pipeline`.
