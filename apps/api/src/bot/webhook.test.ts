import request from "supertest";
import { webhookCallback } from "grammy";
import type { BotFullInfo } from "grammy/types";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { testDeps } from "../test-helpers.ts";
import { createBot } from "./bot.ts";

const SECRET = "a_long_random_secret_123";

// A webhook-mode app whose bot never talks to Telegram: API calls are recorded.
function webhookApp() {
  const sent: string[] = [];
  const bot = createBot({ token: "123456789:abcdefghijklmnopqrstuvwxyz_-0123", miniAppUrl: "https://app.example.com" });
  bot.botInfo = { id: 1, is_bot: true, first_name: "T", username: "t_bot" } as BotFullInfo;
  bot.api.config.use(async (_prev, method) => {
    sent.push(method);
    return { ok: true, result: true } as never;
  });
  const telegramWebhook = webhookCallback(bot, "express", { secretToken: SECRET });
  return { app: createApp({ ...testDeps(), telegramWebhook }), sent };
}

const update = {
  update_id: 1,
  message: {
    message_id: 1,
    date: 1_700_000_000,
    chat: { id: 55, type: "private", first_name: "Abebe" },
    from: { id: 55, is_bot: false, first_name: "Abebe" },
    text: "hello",
  },
};

describe("POST /telegram/webhook", () => {
  it("rejects a call without the secret token and does nothing", async () => {
    const { app, sent } = webhookApp();
    const res = await request(app).post("/telegram/webhook").send(update);
    expect(res.status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("rejects a call with the wrong secret token", async () => {
    const { app, sent } = webhookApp();
    const res = await request(app)
      .post("/telegram/webhook")
      .set("X-Telegram-Bot-Api-Secret-Token", "wrong_secret_value_000")
      .send(update);
    expect(res.status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("handles an update that carries the secret token", async () => {
    const { app, sent } = webhookApp();
    const res = await request(app)
      .post("/telegram/webhook")
      .set("X-Telegram-Bot-Api-Secret-Token", SECRET)
      .send(update);
    expect(res.status).toBe(200);
    expect(sent).toEqual(["sendMessage"]);
  });

  it("does not exist when the bot is not in webhook mode", async () => {
    const res = await request(createApp(testDeps())).post("/telegram/webhook").send(update);
    expect(res.status).toBe(404);
  });
});
