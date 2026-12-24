import { webhookCallback } from "grammy";
import { createApp } from "./app.ts";
import { createBot, setMenuButton } from "./bot/bot.ts";
import { type Config, ConfigError, loadConfig } from "./config.ts";
import { createPrismaClient } from "./db/client.ts";
import { createPrismaUserStore } from "./db/userStore.ts";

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

const app = createApp({
  config,
  userStore: createPrismaUserStore(prisma),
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
  server.close();
  if (bot && config.BOT_MODE === "polling") await bot.stop();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
