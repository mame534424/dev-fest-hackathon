import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { type ChatService, ConversationNotFoundError, createChatService } from "../chat/chatService.ts";
import { createChatStore } from "../chat/chatStore.ts";
import { call, present, say, scriptedLlm } from "../chat/fakeChatLlm.ts";
import type { StoredUser, UserStore } from "../db/userStore.ts";
import { createListingReader } from "../search/listingReader.ts";
import { createSearchService } from "../search/searchListings.ts";
import { axis, createTestDatabase, MODEL, NOW, type TestDatabase } from "../search/testDb.ts";
import { emptySearch, fakeUserStore, testDeps, validInitData } from "../test-helpers.ts";
import { CHAT_TURNS_PER_MINUTE } from "./chat.ts";

const tma = (telegramId: number) => `tma ${validInitData({ id: telegramId, firstName: "T" })}`;
const quiet = { info: () => {}, warn: () => {} };

describe("POST /chat with the real service and database", () => {
  let db: TestDatabase;
  let hp: number;
  let app: ReturnType<typeof createApp>;
  let steps: ReturnType<typeof scriptedLlm>;

  // Users go into the same database as the conversations, as in production.
  function dbUserStore(): UserStore {
    return {
      async upsertByTelegramId({ telegramId, language }) {
        const rows = await db.sql.query<{ id: number; telegram_id: string; language: string | null }>(
          `INSERT INTO users (telegram_id, language) VALUES ($1, $2)
           ON CONFLICT (telegram_id) DO UPDATE SET language = COALESCE(EXCLUDED.language, users.language)
           RETURNING id, telegram_id::text, language`,
          [telegramId, language],
        );
        const r = rows[0]!;
        return { id: r.id, telegramId: Number(r.telegram_id), language: r.language } satisfies StoredUser;
      },
    };
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    hp = await db.add({ brand: "HP", model: "EliteBook 840 G5", specs: { ram_gb: 16 }, price: 45000, at: 10, daysAgo: 2, seller: "telegram:hidden_seller" });
    await db.add({ brand: "Dell", model: "Latitude 7490", price: 52000, at: 20, daysAgo: 5 });
  }, 120_000);
  afterAll(() => db.close());

  function appWith(script: Parameters<typeof scriptedLlm>[0]) {
    steps = scriptedLlm(script);
    const chat = createChatService({
      llm: steps.llm,
      search: createSearchService({ sql: db.sql, embedModel: MODEL, embedQuery: async () => axis(), now: () => NOW, logger: quiet }),
      store: createChatStore(db.sql),
      cards: createListingReader({ sql: db.sql, now: () => NOW }),
      logger: quiet,
    });
    app = createApp(testDeps({}, dbUserStore(), emptySearch, chat));
    return app;
  }

  it("answers a logged-in user with a new conversation, a reply and cards", async () => {
    appWith([call("search_listings", { category: "laptop", budget_max: 50000 }), present("This one fits.", [{ listing_id: hp, reason: "16 GB RAM" }])]);
    const res = await request(app).post("/chat").set("Authorization", tma(5001)).send({ message: "laptop under 50k" });

    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({
      conversationId: expect.any(Number),
      messageId: expect.any(Number),
      reply: "This one fits.",
      suggestBrowse: false,
      cards: [{ id: hp, title: "HP EliteBook 840 G5", priceEtb: 45000, reason: "16 GB RAM", freshness: { label: "recent" } }],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/hidden_seller|seller_key|sellerKey/);
  });

  it("continues the same conversation when its id is sent", async () => {
    appWith([say("What budget?")]);
    const first = await request(app).post("/chat").set("Authorization", tma(5002)).send({ message: "I need a laptop" });
    appWith([say("Got it, 90,000 birr.")]);
    const second = await request(app).post("/chat").set("Authorization", tma(5002)).send({ conversationId: first.body.conversationId, message: "90k" });
    expect(second.status).toBe(200);
    expect(second.body.conversationId).toBe(first.body.conversationId);
    expect(steps.inputs[0]!.messages.map((m) => m.role)).toEqual(["user", "model", "user"]);
  });

  it("answers 404 for another user's conversation and runs nothing", async () => {
    appWith([say("Hi")]);
    const mine = await request(app).post("/chat").set("Authorization", tma(5003)).send({ message: "hello" });
    appWith([say("must not run")]);
    const res = await request(app).post("/chat").set("Authorization", tma(5004)).send({ conversationId: mine.body.conversationId, message: "let me in" });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "conversation_not_found" });
    expect(steps.stepsUsed()).toBe(0);
  });
});

describe("POST /chat input and access", () => {
  const ok: ChatService = async () => ({ conversationId: 1, messageId: 2, reply: "ok", cards: [], suggestBrowse: false });
  const appFor = (chat: ChatService = ok) => createApp(testDeps({}, fakeUserStore(), emptySearch, chat));

  it("needs the Telegram login", async () => {
    const chat = vi.fn(ok);
    const res = await request(appFor(chat)).post("/chat").send({ message: "hi" });
    expect(res.status).toBe(401);
    expect(chat).not.toHaveBeenCalled();
  });

  it.each([
    ["no message", {}],
    ["an empty message", { message: "   " }],
    ["a message over 1000 characters", { message: "x".repeat(1001) }],
    ["a message that is not text", { message: 42 }],
    ["a conversation id that is not a positive whole number", { message: "hi", conversationId: "abc" }],
    ["a negative conversation id", { message: "hi", conversationId: -1 }],
  ])("rejects %s with 400", async (_label, body) => {
    const chat = vi.fn(ok);
    const res = await request(appFor(chat)).post("/chat").set("Authorization", tma(6001)).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_body");
    expect(chat).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON with 400, not 500", async () => {
    const res = await request(appFor()).post("/chat").set("Authorization", tma(6002)).set("Content-Type", "application/json").send("{bad json");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid_json" });
  });

  it("passes the trimmed message and the verified user id, never one from the body", async () => {
    const chat = vi.fn(ok);
    await request(appFor(chat)).post("/chat").set("Authorization", tma(6003)).send({ message: "  hi  ", userId: 999 });
    expect(chat).toHaveBeenCalledWith({ userId: 1, conversationId: undefined, message: "hi" });
  });

  it(`allows ${CHAT_TURNS_PER_MINUTE} messages per user per minute, then 429; other users are not affected`, async () => {
    const chat = vi.fn(ok);
    const app = appFor(chat);
    for (let i = 0; i < CHAT_TURNS_PER_MINUTE; i++) {
      expect((await request(app).post("/chat").set("Authorization", tma(7001)).send({ message: "hi" })).status).toBe(200);
    }
    const blocked = await request(app).post("/chat").set("Authorization", tma(7001)).send({ message: "hi" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(chat).toHaveBeenCalledTimes(CHAT_TURNS_PER_MINUTE);
    expect((await request(app).post("/chat").set("Authorization", tma(7002)).send({ message: "hi" })).status).toBe(200);
  });

  it("maps a missing conversation to 404 and a bug to a 500 without details", async () => {
    const notFound: ChatService = async () => {
      throw new ConversationNotFoundError("x");
    };
    expect((await request(appFor(notFound)).post("/chat").set("Authorization", tma(8001)).send({ message: "hi", conversationId: 5 })).status).toBe(404);

    const bug: ChatService = async () => {
      throw new Error("db password=hunter2 refused");
    };
    const res = await request(appFor(bug)).post("/chat").set("Authorization", tma(8002)).send({ message: "hi" });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "internal" });
  });
});
