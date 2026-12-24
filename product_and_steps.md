# AI Electronics Shopping Assistant: Product and Build Steps

# Part 1: The product

## In one sentence
A Telegram Mini App that helps people in Ethiopia decide which electronic item to buy, using real listings, in English or Amharic.

## The problem
A buyer asks a general chatbot which specs they need, then searches Jiji and many Telegram channels by hand. Posts are messy, repeated and sometimes old, so it is hard to know which one suits them.

## Who it is for
- A student choosing a laptop within a budget
- Someone who has found two adverts and can't decide
- Someone buying a phone or TV who doesn't understand specs

## What the user can do

| Feature | Example | Result |
|---|---|---|
| Ask | "I study medicine, I need a laptop for notes, 50,000 birr" | A follow-up if needed, then up to five items |
| Browse | Choose laptops and a maximum price | A list of listings |
| Compare | Paste two adverts | Table, verdict and seller questions |
| Learn | "Is 8 GB RAM enough for coding?" | A plain answer, marked as general advice |
| History | Open past searches | Earlier questions and results |

## Example conversation
> **User:** I need a laptop for programming and design.
> **App:** What is your maximum budget?
> **User:** 90,000 birr.
> **App:** Here are the listings that fit. Each card shows why it suits you, its price, post date and source link.

## What each card shows
Name, key specs, price, condition, seller if it is a business, post date, freshness label, reason it fits, anything unknown, and the original link.

## Screens
1. **Home:** ask box at the top, categories and listings below
2. **Results:** follow-up question or recommendation cards
3. **Details:** full specs and what to ask the seller
4. **Compare:** two inputs and a side-by-side table
5. **History:** past searches

## Not included
Selling, payments, ordering, and any guarantee of stock or seller honesty.

## Why it can stand out
The user pastes their own two options and gets a clear decision, with missing facts pointed out instead of guessed.

## Possible business (untested)
Shops pay for buyer enquiries or clearly labelled featured listings. Ask at least one shop.

# Part 2: Build steps
Finish and test each step before the next. Commit after each. Task-level detail is in `implementation_plan.md`; who does what is in `TEAM.md`.
Two owners: the **backend and frontend owner** (steps marked B) and the **ingestion teammate** (steps marked I, inside `apps/ingest`). Ingestion and backend meet only in the database.
## Step 0: Prepare
- Choose 2 channels and 1 website; read the website's terms.
- Create the bot, database, AI key and public repository.
- Assign owners (see `TEAM.md`).
- **Done when:** channel pages open without login and everyone can run the repository.
## Step 1 (B): Repository, schema, health route
- npm workspaces, Prisma schema, config validation, `GET /health`.
- **Done when:** `npm run dev` starts, `/health` is ok, tables exist in Supabase.
## Step 2 (B): Telegram login, bot, deployed skeleton
- Verify `initData`, `/me`, bot menu button, deploy web and API.
- **Done when:** the Mini App opens in Telegram and greets the user by name.
## Step 3 (B): Gemini layer with key rotation
- `LLMProvider`, `KeyPool`, `llm:ping`.
- **Done when:** a quota error on one key moves to the next key.
## Step 4 (I): Collect
- Telegram collector, contact removal, upsert by url.
- **Done when:** 30 posts are stored, a second run adds none, no phone numbers in `raw_posts`.
## Step 5 (I): Extract and validate
- AI turns posts into fields. Validate, retry once, set statuses.
- **Done when:** you have checked 20 records by hand and noted the mistakes.
## Step 6 (I): Normalize, dedupe, save
- `identity_key`, `seller_key`, dedupe upsert.
- **Done when:** running the pipeline twice keeps the listing count, and a new price updates the listing.
## Step 7 (I): Embeddings
- Embed every listing at 768 dimensions.
- **Done when:** `search:debug` returns close matches.
## Step 8 (B): Search
- Filter by category, price and specs, then rank by similarity and freshness; `GET /listings`.
- **Done when:** no result ever exceeds the budget.
## Step 9 (B): Chat
- `/chat` with Gemini function calling and saved requirements.
- **Done when:** five different test requests give sensible or honest "not found" answers.
## Step 10 (B): Screens
- Chat thread with cards, typing indicator, Browse tab, details.
- **Done when:** someone outside the team succeeds without help.
## Step 11 (B): History
- List and reopen past chats.
- **Done when:** each user sees only their own history.
## Step 12 (B): Amharic
- Test Amharic script and Latin-letter Amharic.
- **Done when:** 20 messages are understood correctly, or failures are listed.
## Step 13 (B): Compare
- Extract both inputs, mark unknowns, give a verdict.
- **Done when:** it works on adverts the team has not tried before.
## Step 14 (I, stretch): Expand
- More sources, phones and TVs, scheduling.
- **Done when:** the earlier tests still pass.
# Part 3: Timeline

| When | Target |
|---|---|
| Thursday 20:00 (checkpoint) | Steps 1 to 4, extraction started |
| Friday 08:00 (checkpoint) | Steps 5 to 10 |
| Friday 14:00 (checkpoint) | Steps 11 to 13; record a first video |
| Friday 18:00 | Stop adding features |
| Friday 20:00 | Submit |

If you fall behind, skip step 14, then step 11 (history), then the compare screen (keep compare inside the chat). Keep Telegram verification on any route that costs AI calls.

# Part 4: Before submitting
- [ ] Live Mini App link opens with no setup
- [ ] Public repository with commit history and no secrets
- [ ] Two-minute video, no slides
- [ ] One-page description: challenge, starting point and what works, AI use with one corrected mistake, request diagram and a design choice, buyer, route to market and costs, one constraint, data sources, reused code
- [ ] Tested with unexpected input, an unavailable source and an AI failure