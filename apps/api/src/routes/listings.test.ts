import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.ts";
import { QuotaExhaustedError } from "../ai/errors.ts";
import { createSearchService, type SearchService } from "../search/searchListings.ts";
import { axis, createTestDatabase, MODEL, NOW, type TestDatabase } from "../search/testDb.ts";
import { emptySearch, fakeUserStore, testDeps, validInitData } from "../test-helpers.ts";
import { QUESTIONS_PER_MINUTE } from "./listings.ts";

const tma = (initData: string) => `tma ${initData}`;

describe("GET /listings (with a real database)", () => {
  let db: TestDatabase;
  let embedQuery: ReturnType<typeof vi.fn<(text: string) => Promise<number[]>>>;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.add({ brand: "HP", model: "EliteBook 840 G5", specs: { ram_gb: 16 }, price: 45000, at: 10, daysAgo: 2, seller: "telegram:private_seller_a" });
    await db.add({ brand: "Dell", model: "Latitude 7490", specs: { ram_gb: 16 }, price: 52000, at: 20, daysAgo: 5 });
    await db.add({ brand: "Lenovo", model: "ThinkPad X1", price: null, daysAgo: 9 });
    embedQuery = vi.fn(async () => axis());
    app = createApp(
      testDeps({}, fakeUserStore(), createSearchService({ sql: db.sql, embedModel: MODEL, embedQuery, now: () => NOW, logger: { warn: () => {} } })),
    );
  }, 120_000);
  afterAll(() => db.close());

  it("is public: lists listings without a login", async () => {
    const res = await request(app).get("/listings");
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body.listings).toHaveLength(3);
    expect(res.body).toMatchObject({ total: 3, limit: 20, offset: 0, meta: { ranking: "freshness", rankingNote: null } });
    expect(embedQuery).not.toHaveBeenCalled();
  });

  it("applies the filters from the query string", async () => {
    const res = await request(app).get("/listings?category=laptop&budget_max=50000&min_ram_gb=16");
    expect(res.status).toBe(200);
    expect(res.body.listings.map((l: { title: string }) => l.title)).toEqual(["HP EliteBook 840 G5"]);
    expect(res.body.meta.hiddenBySpecUnknown).toBe(0);
  });

  it("returns cards with the link to the post and no seller identity", async () => {
    const res = await request(app).get("/listings?brand=hp");
    const card = res.body.listings[0];
    expect(card.url).toMatch(/^https:\/\/t\.me\//);
    expect(JSON.stringify(res.body)).not.toMatch(/seller_key|sellerKey|private_seller_a/);
  });

  it("rejects bad input with 400 and says which field", async () => {
    const res = await request(app).get("/listings?budget_max=abc&limit=500&category=fridge");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_query");
    expect(res.body.issues.map((i: { field: string }) => i.field).sort()).toEqual(["budget_max", "category", "limit"]);
  });

  it("names the free-text field q in errors, as the caller wrote it", async () => {
    const res = await request(app).get(`/listings?q=${"x".repeat(301)}`);
    expect(res.status).toBe(400);
    expect(res.body.issues).toEqual([expect.objectContaining({ field: "q" })]);
  });

  it("rejects a minimum budget above the maximum", async () => {
    const res = await request(app).get("/listings?budget_min=9&budget_max=1");
    expect(res.status).toBe(400);
  });

  it("needs a login for a free-text question, because it costs an AI call", async () => {
    const res = await request(app).get("/listings?q=laptop%20for%20coding");
    expect(res.status).toBe(401);
    expect(embedQuery).not.toHaveBeenCalled();
  });

  it("rejects a question with a tampered login", async () => {
    const params = new URLSearchParams(validInitData());
    params.set("user", JSON.stringify({ id: 1, first_name: "Mallory" }));
    const res = await request(app).get("/listings?q=laptop").set("Authorization", tma(params.toString()));
    expect(res.status).toBe(401);
    expect(embedQuery).not.toHaveBeenCalled();
  });

  it("ranks by the question for a logged-in user", async () => {
    const res = await request(app).get("/listings?q=laptop%20for%20coding&category=laptop").set("Authorization", tma(validInitData()));
    expect(res.status).toBe(200);
    expect(embedQuery).toHaveBeenCalledWith("laptop for coding");
    expect(res.body.meta.ranking).toBe("semantic");
    expect(res.body.listings[0].title).toBe("HP EliteBook 840 G5");
    expect(res.body.listings[0].similarity).toBeGreaterThan(0.9);
  });

  it("still validates before logging in, so a bad request is a 400", async () => {
    const res = await request(app).get("/listings?q=x&limit=999");
    expect(res.status).toBe(400);
  });
});

describe("GET /listings (search stubbed)", () => {
  it("falls back to newest-first with a note when Gemini is out of quota, instead of failing", async () => {
    const db = await createTestDatabase();
    await db.add({ brand: "HP", price: 40000, at: 10 });
    const search = createSearchService({
      sql: db.sql,
      embedModel: MODEL,
      embedQuery: async () => Promise.reject(new QuotaExhaustedError("paused", 1000)),
      now: () => NOW,
      logger: { warn: () => {} },
    });
    const res = await request(createApp(testDeps({}, fakeUserStore(), search)))
      .get("/listings?q=laptop")
      .set("Authorization", tma(validInitData()));
    expect(res.status).toBe(200);
    expect(res.body.listings).toHaveLength(1);
    expect(res.body.meta).toMatchObject({ ranking: "freshness", rankingNote: "unavailable" });
    await db.close();
  }, 60_000);

  it("limits questions per user, and counts users separately", async () => {
    const search = vi.fn<SearchService>(emptySearch);
    const app = createApp(testDeps({}, fakeUserStore(), search));
    const asUser = (id: number) => tma(validInitData({ id }));

    for (let i = 0; i < QUESTIONS_PER_MINUTE; i++) {
      expect((await request(app).get("/listings?q=a").set("Authorization", asUser(1))).status).toBe(200);
    }
    const blocked = await request(app).get("/listings?q=a").set("Authorization", asUser(1));
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("rate_limited");
    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(search).toHaveBeenCalledTimes(QUESTIONS_PER_MINUTE);

    expect((await request(app).get("/listings?q=a").set("Authorization", asUser(2))).status).toBe(200);
  });

  it("does not limit browsing without a question", async () => {
    const search = vi.fn<SearchService>(emptySearch);
    const app = createApp(testDeps({}, fakeUserStore(), search));
    for (let i = 0; i < QUESTIONS_PER_MINUTE + 5; i++) {
      expect((await request(app).get("/listings?category=laptop")).status).toBe(200);
    }
  });

  it("answers 500 without details when the database fails", async () => {
    const failing: SearchService = async () => {
      throw new Error("connection to db.secret-host.example refused");
    };
    const res = await request(createApp(testDeps({}, fakeUserStore(), failing))).get("/listings");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "internal" });
    expect(JSON.stringify(res.body)).not.toContain("secret-host");
  });

  it("works for a developer with DEV_AUTH_BYPASS, without a header", async () => {
    const app = createApp(testDeps({ DEV_AUTH_BYPASS: true, BOT_TOKEN: undefined }, fakeUserStore(), emptySearch));
    expect((await request(app).get("/listings?q=laptop")).status).toBe(200);
  });
});
