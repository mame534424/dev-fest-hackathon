import { webhookCallback } from "grammy";
import { createGeminiProvider } from "./ai/index.ts";
import { createApp } from "./app.ts";
import { createBot, setMenuButton } from "./bot/bot.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { createPrismaClient } from "./db/client.ts";
import { createChatStore } from "./chat/chatStore.ts";
import { createChatService } from "./chat/chatService.ts";
import { createHistoryService } from "./chat/historyService.ts";
import { createIngestRunner } from "./ingest/ingestRunner.ts";
import { createPrismaDatabase, createPrismaSql } from "./db/sql.ts";
import { createPrismaUserStore } from "./db/userStore.ts";
import { createListingReader } from "./search/listingReader.ts";
import { createSearchService } from "./search/searchListings.ts";

function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

const config = loadConfigOrExit();

const prisma = createPrismaClient(config.DATABASE_URL);

const bot =
  config.BOT_MODE !== "off" && config.BOT_TOKEN && config.MINI_APP_URL
    ? createBot({ token: config.BOT_TOKEN, miniAppUrl: config.MINI_APP_URL })
    : undefined;

// Questions are embedded with the chat keys, using the same model the listings were embedded with.
// Without keys or a model the search still works; it orders by newest post.
const llm = createGeminiProvider(config, "chat");
const search = createSearchService({
  sql: createPrismaSql(prisma),
  // The fake listings of `npm run db:seed` must never reach real users.
  excludeSeed: config.NODE_ENV === "production",
  embedModel: config.GEMINI_EMBED_MODEL,
  embedQuery: llm && config.GEMINI_EMBED_MODEL ? async (text) => (await llm.embed([text], { role: "query" }))[0] ?? [] : undefined,
});

const chatStore = createChatStore(createPrismaDatabase(prisma));
const listingReader = createListingReader({ sql: createPrismaSql(prisma), excludeSeed: config.NODE_ENV === "production" });
const chat = createChatService({
  llm: config.GEMINI_CHAT_MODEL ? llm : undefined,
  search,
  store: chatStore,
  cards: listingReader,
});
const history = createHistoryService({ store: chatStore, cards: listingReader });
// Scheduled ingestion (Task 14.1): only when INGEST_SECRET is set.
const ingestRunner = config.INGEST_SECRET ? createIngestRunner({ timeoutMs: config.INGEST_TIMEOUT_MIN * 60_000 }) : undefined;

const app = createApp({
  config,
  ingest: ingestRunner && config.INGEST_SECRET ? { runner: ingestRunner, secret: config.INGEST_SECRET } : undefined,
  userStore: createPrismaUserStore(prisma),
  search,
  chat,
  history,
  telegramWebhook:
    bot && config.BOT_MODE === "webhook"
      ? webhookCallback(bot, "express", { secretToken: config.TELEGRAM_WEBHOOK_SECRET })
      : undefined,
});

const server = app.listen(config.PORT, () => {
  console.log(`API listening on http://localhost:${config.PORT} (${config.NODE_ENV})`);
  if (config.DEV_AUTH_BYPASS) console.warn("DEV_AUTH_BYPASS is on: every request acts as the dev user.");
});

// The API keeps serving if Telegram is unreachable; only the bot is affected.
if (bot && config.MINI_APP_URL) {
  const miniAppUrl = config.MINI_APP_URL;
  void (async () => {
    try {
      await setMenuButton(bot, miniAppUrl);
      if (config.BOT_MODE === "polling") {
        // A webhook and long polling cannot run together; drop any webhook left from a deploy.
        await bot.api.deleteWebhook();
        console.log("Bot started (long polling).");
        await bot.start();
      } else {
        console.log(`Bot ready (webhook at ${config.API_PUBLIC_URL ?? "<API_PUBLIC_URL>"}/telegram/webhook).`);
      }
    } catch (err) {
      console.error("Bot failed to start:", err instanceof Error ? err.message : "unknown error");
    }
  })();
}

// Render stops instances with SIGTERM.
async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down.`);
  ingestRunner?.stop();
  server.close();
  if (bot && config.BOT_MODE === "polling") await bot.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
