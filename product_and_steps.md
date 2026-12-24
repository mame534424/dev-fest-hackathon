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

Finish and test each step before the next. Commit after each.

## Step 0: Prepare
- Choose 2 channels and 1 website; read the website's terms.
- Create the bot, database, AI key and public repository.
- Assign one owner per area: data, backend and AI, frontend and pitch.
- **Done when:** channel pages open without login and everyone can run the repository.

Detailed tasks, tests and demos for each step: `implementation_plan.md`.

## Step 1: Skeleton and login
- Set up Next.js, Express and the database tables. Verify Telegram `initData` (with a dev bypass for browser testing). Deploy both.
- **Done when:** the Mini App opens in Telegram and greets the user by name using a verified reply from the API.

## Step 2: Collect
- Write one Telegram collector. Save text, link and date, with phone numbers removed.
- **Done when:** 30 posts are stored and a second run adds no duplicates.

## Step 3: Extract and clean
- AI turns posts into fields. Validate and merge reposts.
- **Done when:** you have checked 20 records by hand and noted the mistakes.

## Step 4: Search
- Filter by category, price and specs, then rank by similarity.
- **Done when:** no result ever exceeds the budget.

## Step 5: Chat
- A free-form chat where Gemini calls our search tool. It asks a follow-up only when a missing detail would change the results, and explains each pick. Free-tier keys rotate when one hits its quota.
- **Done when:** five different test requests give sensible or honest "not found" answers.

## Step 6: Screens
- Build the chat thread with cards inside messages, a typing indicator, details and a browse tab.
- **Done when:** someone outside the team succeeds without help.

## Step 7: History
- Show each user their past conversations and let them continue one.
- **Done when:** each user sees only their own history.

## Step 8: Amharic
- Test Amharic script and Latin-letter Amharic.
- **Done when:** 20 messages are understood correctly, or failures are listed.

## Step 9: Compare
- Extract both inputs, mark unknowns, give a verdict.
- **Done when:** it works on adverts the team has not tried before.

## Step 10: Expand
- Add more sources, then phones and TVs.
- **Done when:** the earlier tests still pass.

# Part 3: Timeline

| When | Target |
|---|---|
| Thursday 20:00 (checkpoint) | Steps 1 to 4 |
| Friday 08:00 (checkpoint) | Steps 5 and 6 |
| Friday 14:00 (checkpoint) | Steps 7 to 9; record a first video |
| Friday 18:00 | Stop adding features |
| Friday 20:00 | Submit |

If you fall behind, skip step 10, then history, then the compare screen (keep compare inside the chat). Keep Telegram verification on any route that costs AI calls.

# Part 4: Before submitting
- [ ] Live Mini App link opens with no setup
- [ ] Public repository with commit history and no secrets
- [ ] Two-minute video, no slides
- [ ] One-page description: challenge, starting point and what works, AI use with one corrected mistake, request diagram and a design choice, buyer, route to market and costs, one constraint, data sources, reused code
- [ ] Tested with unexpected input, an unavailable source and an AI failure