import { Bot, InlineKeyboard } from "grammy";

export const WELCOME_TEXT =
  "Welcome! Tell me what you want to buy (laptop, phone or TV) and your budget, and I will find real listings for you.\n\n" +
  "እንኳን ደህና መጡ! ምን መግዛት እንደሚፈልጉ (ላፕቶፕ፣ ስልክ ወይም ቲቪ) እና በጀትዎን ይንገሩኝ፣ እውነተኛ ዝርዝሮችን አገኝልዎታለሁ።";

export const OPEN_BUTTON_TEXT = "Open the assistant / ክፈት";

export function createBot(options: { token: string; miniAppUrl: string }): Bot {
  const { token, miniAppUrl } = options;
  const bot = new Bot(token);

  bot.command("start", (ctx) =>
    ctx.reply(WELCOME_TEXT, {
      reply_markup: new InlineKeyboard().webApp(OPEN_BUTTON_TEXT, miniAppUrl),
    }),
  );

  // Anything else: point the user to the app instead of staying silent.
  bot.on("message", (ctx) =>
    ctx.reply("Tap the button to open the assistant.", {
      reply_markup: new InlineKeyboard().webApp(OPEN_BUTTON_TEXT, miniAppUrl),
    }),
  );

  bot.catch((err) => {
    // Log the error message only: the update can contain user text.
    console.error("Bot error:", err.error instanceof Error ? err.error.message : "unknown error");
  });

  return bot;
}

/** Makes the bot's menu button open the Mini App. Called once at startup. */
export async function setMenuButton(bot: Bot, miniAppUrl: string): Promise<void> {
  await bot.api.setChatMenuButton({
    menu_button: { type: "web_app", text: "Shop", web_app: { url: miniAppUrl } },
  });
}
