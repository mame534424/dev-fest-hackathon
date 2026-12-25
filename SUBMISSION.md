# Nujum: AI electronics shopping assistant (DevFest Addis 2026, Challenge 01)

**Live:** https://t.me/dev_post_elec_bot (send /start, tap the button) · **Code:** https://github.com/mame534424/dev-fest-hackathon

## Challenge and what works
Challenge 01, AI-Powered Telegram Mini Apps, "shopping by chat". A buyer in Ethiopia looking for a laptop searches many Telegram channels and websites by hand; posts are messy, repeated and often old. Nujum is a Mini App where you say what you need in English or Amharic ("a laptop for programming, 80k") and get real, current adverts that fit, each with why it fits, price, post date and a link to the original.

Started Thursday 24 December from an empty repository. Working now, in the deployed Mini App:
- **Chat** in English, Amharic and mixed text: asks one question when the budget is missing, searches, shows up to 5 listing cards with a reason each. Budget is a hard limit.
- **Compare** inside the chat: "compare the Lenovo and the HP" gives a verdict for your use, with missing facts marked "not stated".
- **Browse** with filters (budget, RAM, storage, condition, brand) and a details sheet. **History** of past chats, which can be continued.
- **Data:** 325 active laptop listings from 2 public Telegram shop channels and the Addiyon website, deduplicated, refreshed every 6 hours.
- Login is the Telegram sign-in data, checked on the server. No sign-up.

## How we used AI tools, and a mistake we caught
We built with AI coding assistants and checked every result with tests, live scenario scripts, an eval of 21 English, Amharic and mixed chat messages (`npm run eval:chat`, last run 21 of 21 passed), and by reading real outputs. 25 caught mistakes are in `AI_LOG.md`. One example: asked for "a laptop around 60k for programming", Gemini quietly searched 55,000 to 65,000 birr and showed laptops up to 63,000. A live check "every card is within 60,000" failed, and the saved search row showed the widened filter. Fix: the named budget is the exact maximum, and filters are applied in SQL, so the model cannot widen a search without asking. Another: Amharic replies contained letters from Arabic, Thai and Hebrew inside Amharic words; a native speaker caught it, and the server now detects such words and asks Gemini to rewrite them.

## How a request moves
```
Telegram app ── opens ──> Mini App (Next.js, Vercel)
                              │  POST /chat  + signed Telegram initData
                              v
                     API (Express, Render) ── verify signature, rate limit (5/min)
                              │
                     Gemini (function calling) ── search_listings / compare_listings / present_listings
                              │                          │
                              │                          v
                              │              Postgres + pgvector: filters in SQL, ranked by meaning
                              v
                     cards re-read from the database (never from the model) ──> Mini App

Every 6 h: cron-job.org ── POST /internal/ingest ──> API starts the pipeline:
  Telegram channels + Addiyon ─> remove phone numbers/handles ─> Gemini extracts specs as JSON
  ─> checked against the post text ─> dedupe ─> embed ─> Postgres
```
**Design choice:** the model decides when to ask, search and compare, but it never writes a price or spec. Cards come only from database rows its search returned, re-read on the server. We rejected letting the model write the recommendation text with facts in it, because in tests it made up or rounded numbers.

**Failure recovery:** Gemini down or out of quota: the chat says so and offers Browse, which needs no AI. Several API keys rotate when one hits its quota. A source that fails is reported and the others continue; an ingestion run that stops continues on the next one. Model answer with no cards although its search found listings: the server asks once more.

## Buyer, route to market, costs
- **Buyer:** electronics shops in Addis that already advertise on Telegram. They would pay for qualified buyer enquiries (a "contact the seller" step, not built yet) or clearly labelled featured listings. Users never pay. Untested: next step is to ask 3 shops in our channels.
- **Route to market:** the bot link shared in the same Telegram shop channels and student groups where buyers already look; each shop that joins brings its followers.
- **Costs today:** zero; free tiers of Gemini, Render, Vercel and Prisma Postgres. At scale: a paid Render instance and database (tens of dollars a month) and Gemini usage. Extraction and embedding happen once per advert; a chat reply uses one small-model call plus at most 3 tool steps.

## One constraint and how we solved it
**Free hosting sleeps.** Render's free instance stops after 15 minutes without incoming requests, so an in-process cron never ran reliably, and Render's cron jobs are paid. We added a secret-protected `POST /internal/ingest` that starts ingestion as a separate process, and an outside scheduler calls it every 6 hours and pings `/health` every 10 minutes. A second constraint: Gemini's free tier allows about 500 extraction requests a day, so the pipeline reads 5 posts per request, only new or changed adverts, and continues the next day when the quota ends.

## Data sources
Public pages only, no login: Telegram channels `t.me/s/dagilaptop` and `t.me/s/natComputers`, and the laptop category of addiyon.com (robots.txt obeyed, one request at a time). Phone numbers, `@handles` and seller names are removed before anything is stored; website sellers are kept only as a salted hash.

## Reused code and services
No code written before the event. Open-source libraries: Express, Next.js, grammY, Prisma, Cheerio, Zod, Vitest. AI services: Google Gemini (chat, extraction, embeddings), and AI coding assistants during the build.
