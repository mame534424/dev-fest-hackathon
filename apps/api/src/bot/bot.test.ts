import type { BotFullInfo, Update } from "grammy/types";
import { describe, expect, it } from "vitest";
import { createBot, OPEN_BUTTON_TEXT, setMenuButton, WELCOME_TEXT } from "./bot.ts";

const MINI_APP_URL = "https://app.example.com";
// Only the fields the bot reads matter; the rest are filled so the type is satisfied.
const botInfo: BotFullInfo = {
  id: 123456789,
  is_bot: true,
  first_name: "TestBot",
  username: "test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_guest_queries: false,
  supports_inline_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

// A bot whose Telegram API calls are recorded, not sent.
function testBot() {
  const calls: { method: string; payload: Record<string, unknown> }[] = [];
  const bot = createBot({ token: "123456789:abcdefghijklmnopqrstuvwxyz_-0123", miniAppUrl: MINI_APP_URL });
  bot.botInfo = botInfo;
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: true } as never;
  });
  return { bot, calls };
}

function messageUpdate(text: string): Update {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 1_700_000_000,
      chat: { id: 55, type: "private", first_name: "Abebe" },
      from: { id: 55, is_bot: false, first_name: "Abebe" },
      text,
      ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.length }] } : {}),
    },
  } as Update;
}

describe("bot", () => {
  it("/start replies in English and Amharic with a button that opens the Mini App", async () => {
    const { bot, calls } = testBot();
    await bot.handleUpdate(messageUpdate("/start"));

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("sendMessage");
    expect(call.payload["chat_id"]).toBe(55);
    expect(call.payload["text"]).toBe(WELCOME_TEXT);
    expect(WELCOME_TEXT).toMatch(/[\u1200-\u137F]/); // contains Ethiopic script
    expect(call.payload["reply_markup"]).toEqual({
      inline_keyboard: [[{ text: OPEN_BUTTON_TEXT, web_app: { url: MINI_APP_URL } }]],
    });
  });

  it("points other messages to the app instead of ignoring them", async () => {
    const { bot, calls } = testBot();
    await bot.handleUpdate(messageUpdate("hello"));
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]!.payload["reply_markup"])).toContain(MINI_APP_URL);
  });

  it("setMenuButton points the menu button at the Mini App", async () => {
    const { bot, calls } = testBot();
    await setMenuButton(bot, MINI_APP_URL);
    expect(calls[0]).toEqual({
      method: "setChatMenuButton",
      payload: { menu_button: { type: "web_app", text: "Shop", web_app: { url: MINI_APP_URL } } },
    });
  });
});
