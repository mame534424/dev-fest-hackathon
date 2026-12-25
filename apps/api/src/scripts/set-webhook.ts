// Registers (or removes) the Telegram webhook for the deployed API.
// Usage: npm run bot:webhook            set it to ${API_PUBLIC_URL}/telegram/webhook
//        npm run bot:webhook -- delete  remove it (before switching back to polling)
import { Bot } from "grammy";
import { loadConfig } from "../config.ts";

const config = loadConfig();
if (!config.BOT_TOKEN) {
  console.error("BOT_TOKEN is required.");
  process.exit(1);
}
const bot = new Bot(config.BOT_TOKEN);

if (process.argv[2] === "delete") {
  await bot.api.deleteWebhook();
  console.log("Webhook removed.");
} else {
  if (!config.API_PUBLIC_URL || !config.TELEGRAM_WEBHOOK_SECRET) {
    console.error("API_PUBLIC_URL and TELEGRAM_WEBHOOK_SECRET are required.");
    process.exit(1);
  }
  const url = `${config.API_PUBLIC_URL.replace(/\/+$/, "")}/telegram/webhook`;
  await bot.api.setWebhook(url, {
    secret_token: config.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates: ["message"],
    drop_pending_updates: true,
  });
  const info = await bot.api.getWebhookInfo();
  console.log(`Webhook set: ${info.url} (pending updates: ${info.pending_update_count})`);
}
