import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { createChatStore } from "../chat/chatStore.ts";
import { createHistoryService, type HistoryService } from "../chat/historyService.ts";
import type { StoredUser, UserStore } from "../db/userStore.ts";
import { createListingReader } from "../search/listingReader.ts";
import { createTestDatabase, NOW, type TestDatabase } from "../search/testDb.ts";
import { emptySearch, fakeUserStore, testDeps, unusedChat, validInitData } from "../test-helpers.ts";
import { HISTORY_REQUESTS_PER_MINUTE } from "./history.ts";

const ALICE = 9001;
const BOB = 9002;
const tma = (telegramId: number) => `tma ${validInitData({ id: telegramId, firstName: "T" })}`;

let db: TestDatabase;
let app: ReturnType<typeof createApp>;
let hp: number;
let sold: number;
const userIds: Record<number, number> = {};

// Users in the same database as the conversations, as in production.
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

/** A conversation written straight into the database, `minutesAgo` old. */
async function conversation(telegramId: number, minutesAgo: number, messages: { role: "USER" | "ASSISTANT"; content: string; cards?: unknown }[]) {
  const userId = userIds[telegramId] ?? (userIds[telegramId] = (await dbUserStore().upsertByTelegramId({ telegramId, language: null })).id);
  const at = new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
  const rows = await db.sql.query<{ id: number }>(
    `INSERT INTO conversations (user_id, requirements, created_at, updated_at) VALUES ($1, '{}', ($2::timestamptz AT TIME ZONE 'UTC'), ($2::timestamptz AT TIME ZONE 'UTC')) RETURNING id`,
    [userId, at],
  );
  const id = rows[0]!.id;
  for (const m of messages) {
    await db.sql.query(`INSERT INTO messages (conversation_id, role, content, cards, created_at) VALUES ($1, $2::"MessageRole", $3, $4::jsonb, ($5::timestamptz AT TIME ZONE 'UTC'))`, [
      id,
      m.role,
      m.content,
      m.cards === undefined ? null : JSON.stringify(m.cards),
      at,
    ]);
  }
  return id;
}

beforeAll(async () => {
  db = await createTestDatabase();
  hp = await db.add({ brand: "HP", model: "EliteBook 840 G5", specs: { ram_gb: 16 }, price: 45000, daysAgo: 2, seller: "telegram:hidden_seller_x" });
  sold = await db.add({ brand: "Dell", model: "XPS 13", price: 60000, availability: "SOLD" });
  const store = createChatStore(db.sql);
  const history = createHistoryService({ store, cards: createListingReader({ sql: db.sql, now: () => NOW }) });
  app = createApp(testDeps({}, dbUserStore(), emptySearch, unusedChat, history));
}, 120_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.sql.query(`DELETE FROM conversations`);
});

describe("GET /history", () => {
  it("needs the Telegram login", async () => {
    expect((await request(app).get("/history")).status).toBe(401);
    expect((await request(app).get("/history/1")).status).toBe(401);
  });

  it("lists only the caller's conversations, most recently used first, with title and counts", async () => {
    const old = await conversation(ALICE, 120, [
      { role: "USER", content: "I need a laptop" },
      { role: "ASSISTANT", content: "What is your budget?" },
    ]);
    const recent = await conversation(ALICE, 5, [
      { role: "USER", content: "Is 8 GB RAM enough for coding?" },
      { role: "ASSISTANT", content: "General advice: usually yes." },
    ]);
    await conversation(BOB, 1, [{ role: "USER", content: "Bob's secret question" }]);

    const res = await request(app).get("/history").set("Authorization", tma(ALICE));
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toMatchObject({ total: 2, limit: 20, offset: 0 });
    expect(res.body.conversations.map((c: { id: number }) => c.id)).toEqual([recent, old]);
    expect(res.body.conversations[1]).toEqual({
      id: old,
      title: "I need a laptop",
      lastMessage: "What is your budget?",
      messageCount: 2,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      updatedAt: expect.stringMatching(/Z$/),
    });
    expect(JSON.stringify(res.body)).not.toContain("Bob's secret");
  });

  it("leaves out conversations without messages, and answers an empty list for a new user", async () => {
    await conversation(ALICE, 3, []);
    const res = await request(app).get("/history").set("Authorization", tma(ALICE));
    expect(res.body).toMatchObject({ conversations: [], total: 0 });
    expect((await request(app).get("/history").set("Authorization", tma(9999))).body.conversations).toEqual([]);
  });

  it("shortens long titles", async () => {
    await conversation(ALICE, 1, [{ role: "USER", content: `${"laptop ".repeat(40)}end` }]);
    const title: string = (await request(app).get("/history").set("Authorization", tma(ALICE))).body.conversations[0].title;
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
  });

  it("pages with limit and offset, and keeps the total past the end", async () => {
    for (let i = 0; i < 5; i++) await conversation(ALICE, 10 - i, [{ role: "USER", content: `question ${i}` }]);
    const page = await request(app).get("/history?limit=2&offset=2").set("Authorization", tma(ALICE));
    expect(page.body.conversations.map((c: { title: string }) => c.title)).toEqual(["question 2", "question 1"]);
    expect(page.body.total).toBe(5);
    const past = await request(app).get("/history?limit=2&offset=10").set("Authorization", tma(ALICE));
    expect(past.body).toMatchObject({ conversations: [], total: 5 });
  });

  it("rejects a bad limit or offset with 400", async () => {
    for (const q of ["limit=0", "limit=51", "limit=abc", "offset=-1"]) {
      expect((await request(app).get(`/history?${q}`).set("Authorization", tma(ALICE))).status).toBe(400);
    }
  });
});

describe("GET /history/:id", () => {
  it("returns the messages with their cards, facts re-read from the database", async () => {
    const id = await conversation(ALICE, 2, [
      { role: "USER", content: "laptop under 50k" },
      { role: "ASSISTANT", content: "This one fits.", cards: [{ listing_id: hp, reason: "16 GB RAM" }] },
    ]);
    const res = await request(app).get(`/history/${id}`).set("Authorization", tma(ALICE));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, createdAt: expect.stringMatching(/Z$/), updatedAt: expect.stringMatching(/Z$/) });
    expect(res.body.messages.map((m: { role: string; text: string }) => [m.role, m.text])).toEqual([
      ["user", "laptop under 50k"],
      ["assistant", "This one fits."],
    ]);
    expect(res.body.messages[1].cards).toEqual([
      expect.objectContaining({ id: hp, title: "HP EliteBook 840 G5", priceEtb: 45000, reason: "16 GB RAM", available: true, freshness: { label: "recent", ageDays: 2 } }),
    ]);
    expect(res.body.messages[0].cards).toEqual([]);
    expect(JSON.stringify(res.body)).not.toMatch(/hidden_seller_x|seller_key|sellerKey|availability/);
  });

  it("still shows a card that has sold since, marked as no longer available", async () => {
    const id = await conversation(ALICE, 2, [
      { role: "USER", content: "x" },
      { role: "ASSISTANT", content: "See these.", cards: [{ listing_id: sold, reason: "was cheap" }, { listing_id: 999_999, reason: "gone" }] },
    ]);
    const cards = (await request(app).get(`/history/${id}`).set("Authorization", tma(ALICE))).body.messages[1].cards;
    expect(cards).toEqual([expect.objectContaining({ id: sold, available: false, reason: "was cheap" })]);
  });

  it("answers 404 for another user's conversation, exactly like one that does not exist", async () => {
    const bobs = await conversation(BOB, 1, [{ role: "USER", content: "Bob's secret question" }]);
    const theirs = await request(app).get(`/history/${bobs}`).set("Authorization", tma(ALICE));
    const missing = await request(app).get(`/history/987654`).set("Authorization", tma(ALICE));
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual({ error: "conversation_not_found" });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual(theirs.body);
  });

  it("rejects an id that is not a positive whole number with 400", async () => {
    for (const bad of ["abc", "0", "-3", "1.5", "99999999999"]) {
      expect((await request(app).get(`/history/${bad}`).set("Authorization", tma(ALICE))).status).toBe(400);
    }
  });
});

describe("history limits", () => {
  it(`allows ${HISTORY_REQUESTS_PER_MINUTE} requests per user per minute, then 429`, async () => {
    const list = vi.fn<HistoryService["list"]>(async () => ({ conversations: [], total: 0 }));
    const stub = createApp(testDeps({}, fakeUserStore(), emptySearch, unusedChat, { list, get: async () => null }));
    for (let i = 0; i < HISTORY_REQUESTS_PER_MINUTE; i++) await request(stub).get("/history").set("Authorization", tma(7));
    expect((await request(stub).get("/history").set("Authorization", tma(7))).status).toBe(429);
    expect((await request(stub).get("/history").set("Authorization", tma(8))).status).toBe(200);
    expect(list).toHaveBeenCalledTimes(HISTORY_REQUESTS_PER_MINUTE + 1);
  });
});
