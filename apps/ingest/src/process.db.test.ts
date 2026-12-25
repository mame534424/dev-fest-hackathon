import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Db, utc } from "./db.ts";
import { answer, FakeLlm, notAListing, testRetry } from "./fakeLlm.ts";
import { BadRequestError, LlmSetupError, QuotaExhaustedError, TransientLlmError } from "./llm.ts";
import { processPending } from "./process.ts";
import { createTestDb, testDatabaseUrl } from "./testDb.ts";

const g5 = { brand: "HP", model: "EliteBook 840 G5", cpu: "i5-8350U", ram_gb: 16, storage_gb: 256, condition: "USED" };
const text = (price: string) => `HP EliteBook 840 G5 i5-8350U 16/256 used ${price}`;

describe.skipIf(!testDatabaseUrl)("processPending with a real database", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await createTestDb()));
  afterAll(() => drop());
  beforeEach(() => db.query("TRUNCATE raw_posts, products, stores, listings RESTART IDENTITY CASCADE"));

  let nextId = 0;
  async function addPost(postText: string, day: number, channel = "shop_a") {
    nextId += 1;
    await db.query(
      `INSERT INTO raw_posts (source, channel, seller_key, url, text_redacted, posted_at) VALUES ('telegram', $1, $2, $3, $4, $5)`,
      [channel, `telegram:${channel}`, `https://t.me/${channel}/${nextId}`, postText, utc(new Date(Date.UTC(2026, 11, day)))],
    );
  }
  const waits: number[] = [];
  const process = (llm: FakeLlm, stores = new Map<string, string>(), retry = { ...testRetry, rounds: 1 }) =>
    processPending(db, llm, { categories: ["LAPTOP"], stores, delayMs: 1, cooldownMs: 99, retry, sleep: async (ms) => void waits.push(ms), log: () => {} });
  const listings = async () => (await db.query("SELECT l.*, p.identity_key FROM listings l JOIN products p ON p.id = l.product_id ORDER BY l.id")).rows;
  const statuses = async () => (await db.query("SELECT status, error FROM raw_posts ORDER BY id")).rows;

  it("saves product and listing, and a second run changes nothing", async () => {
    await addPost(text("45,000"), 20);
    expect(await process(new FakeLlm([answer({ ...g5, price_etb: 45000, seller_claims: ["like new"] })]))).toMatchObject({ extracted: 1, inserted: 1 });
    expect(await process(new FakeLlm())).toMatchObject({ extracted: 0, inserted: 0, updated: 0 });
    const rows = await listings();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      identity_key: "laptop|hp|elitebook 840 g5|i5-8350u|16|256", price_etb: 45000, condition: "USED", availability: "ACTIVE",
      seller_key: "telegram:shop_a", store_id: null, seller_claims: ["like new"], price_history: null, posted_at: new Date(Date.UTC(2026, 11, 20)),
    });
    expect(await statuses()).toEqual([{ status: "EXTRACTED", error: null }]);
  });

  it("a repost with a new price updates the row and keeps the old price", async () => {
    await addPost(text("45,000"), 20);
    await addPost(text("43,000"), 22);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 }), answer({ ...g5, model: "840 G5", price_etb: 43000 })]));
    const rows = await listings();
    expect(rows).toHaveLength(1);
    expect(rows[0].price_etb).toBe(43000);
    expect(rows[0].price_history).toEqual([{ price_etb: 45000, seen_at: expect.any(String) }]);
  });

  it("an older post never overwrites a newer one", async () => {
    await addPost(text("43,000"), 22);
    await process(new FakeLlm([answer({ ...g5, price_etb: 43000 })]));
    await addPost(text("50,000"), 10);
    expect(await process(new FakeLlm([answer({ ...g5, price_etb: 50000 })]))).toMatchObject({ extracted: 1, inserted: 0, updated: 0 });
    expect(await listings()).toMatchObject([{ price_etb: 43000, price_history: null }]);
  });

  it("another seller or condition is a new listing of the same product", async () => {
    await addPost(text("45,000"), 20);
    await addPost(text("46,000"), 20, "shop_b");
    await addPost(`brand new ${text("60,000")}`, 21);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 }), answer({ ...g5, price_etb: 46000 }), answer({ ...g5, condition: "NEW", price_etb: 60000 })]));
    const rows = await listings();
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.product_id)).size).toBe(1);
  });

  it("never shows one advert's screen size or graphics card on another", async () => {
    const specs = async () => (await db.query("SELECT specs FROM products")).rows;
    const full = { ...g5, screen_in: 14, gpu: "NVIDIA RTX 3050" };
    const advert = `${text("45,000")} 14 inch NVIDIA RTX 3050`;
    await addPost(advert, 20);
    await addPost(advert.replace("NVIDIA ", ""), 20, "shop_b");
    await process(new FakeLlm([answer({ ...full, price_etb: 45000 }), answer({ ...full, gpu: "RTX 3050", price_etb: 45000 })]));
    expect(await specs()).toEqual([{ specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256, screen_in: 14, gpu: "NVIDIA RTX 3050" } }]);

    await addPost(advert.replace("14 inch", "14.1 inch"), 21, "shop_c");
    await process(new FakeLlm([answer({ ...full, screen_in: 14.1, price_etb: 45000 })]));
    expect(await specs()).toEqual([{ specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256, gpu: "NVIDIA RTX 3050" } }]);

    await addPost(`${text("45,000")} RTX 3050 Ti`, 21, "shop_d");
    await process(new FakeLlm([answer({ ...g5, gpu: "RTX 3050 Ti", price_etb: 45000 })]));
    expect(await specs()).toEqual([{ specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256 } }]);
  });

  it("a newer advert does not keep the claims of an older one", async () => {
    await addPost(text("45,000"), 20);
    await addPost(text("44,000"), 21);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000, seller_claims: ["battery 90%"] }), answer({ ...g5, price_etb: 44000 })]));
    expect(await listings()).toMatchObject([{ price_etb: 44000, seller_claims: null }]);
  });

  it("a sold post marks the listing SOLD", async () => {
    await addPost(text("45,000"), 20);
    await addPost(`SOLD ${text("45,000")}`, 21);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 }), answer({ ...g5, price_etb: 45000, sold: true })]));
    expect(await listings()).toMatchObject([{ availability: "SOLD", price_history: null }]);
  });

  const edit = (newText: string) => db.query("UPDATE raw_posts SET text_redacted = $1, status = 'PENDING'", [newText]);

  it("a post edited to SOLD marks its listing SOLD", async () => {
    await addPost(text("45,000"), 20);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 })]));
    await edit(`${text("45,000")} Edit SOLD`);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000, sold: true })]));
    expect(await listings()).toMatchObject([{ availability: "SOLD", price_etb: 45000, price_history: null }]);
  });

  it("a post whose whole text became SOLD also marks its listing", async () => {
    await addPost(text("45,000"), 20);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 })]));
    await edit("SOLD");
    expect(await process(new FakeLlm([notAListing]))).toMatchObject({ skipped: 1, retired: 1 });
    expect(await listings()).toMatchObject([{ availability: "SOLD" }]);
  });

  it("an edit that changes the product hides the old listing, and a failed re-read changes nothing", async () => {
    await addPost(text("45,000"), 20);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 })]));
    await edit("junk");
    await process(new FakeLlm(["junk", "junk"]));
    expect(await listings()).toMatchObject([{ availability: "ACTIVE" }]);
    await edit("HP EliteBook 840 G6 45,000");
    await process(new FakeLlm([answer({ brand: "HP", model: "EliteBook 840 G6", price_etb: 45000 })]));
    expect(await listings()).toMatchObject([{ availability: "UNAVAILABLE" }, { availability: "ACTIVE" }]);
  });

  it("the same offer twice in one post is not a price change", async () => {
    await addPost(`${text("45,000")}, touch 48,000`, 20);
    await process(new FakeLlm([answer({ ...g5, price_etb: 45000 }, { ...g5, price_etb: 48000 })]));
    expect(await listings()).toMatchObject([{ price_etb: 45000, price_history: null }]);
  });

  it("creates a store only for configured channels", async () => {
    await addPost(text("45,000"), 20, "Shop_B");
    await process(new FakeLlm([answer(g5)]), new Map([["shop_b", "Shop B"]]));
    expect((await db.query("SELECT display_name, public_url FROM stores")).rows).toEqual([{ display_name: "Shop B", public_url: "https://t.me/Shop_B" }]);
    expect((await listings())[0].store_id).not.toBeNull();
  });

  it("marks skipped and failed posts, and one failure does not stop the next", async () => {
    await addPost("Merry Christmas", 1);
    await addPost(text("ask"), 2);
    await addPost(text("45,000"), 3);
    await process(new FakeLlm([notAListing, "junk", "junk", answer({ ...g5, price_etb: 45000 })]));
    expect(await statuses()).toEqual([
      { status: "SKIPPED", error: null }, { status: "FAILED", error: "not valid JSON" }, { status: "EXTRACTED", error: null },
    ]);
  });

  it("waits out a short limit, and stops with posts still pending when the quota is gone", async () => {
    await addPost(text("45,000"), 1);
    await addPost(text("45,000"), 2);
    waits.length = 0;
    const quota = () => new QuotaExhaustedError("limit");
    const result = await process(new FakeLlm([quota(), answer(g5), quota(), quota(), quota()]));
    expect(result).toMatchObject({ extracted: 1, stillPending: 1 });
    expect(waits.filter((w) => w === 99)).toHaveLength(3);
    expect((await statuses())[1]).toEqual({ status: "PENDING", error: null });
  });

  const inRounds = (llm: FakeLlm, retry = testRetry) => process(llm, new Map(), retry);

  it("waits as long as Gemini asks when it says so", async () => {
    await addPost(text("45,000"), 1);
    waits.length = 0;
    const limit = new QuotaExhaustedError("limit", { retryAfterMs: 34_000 });
    expect(await inRounds(new FakeLlm([limit, answer(g5)]))).toMatchObject({ extracted: 1, stillPending: 0, pendingReason: null });
    expect(waits).toEqual([34_000]);
  });

  it("a daily limit stops at once, leaves the rest pending and gives the reason; the next run continues", async () => {
    await addPost(text("45,000"), 1);
    await addPost(text("45,000"), 2);
    waits.length = 0;
    const daily = new QuotaExhaustedError("limit", { daily: true, retryAfterMs: 5 });
    expect(await inRounds(new FakeLlm([answer(g5), daily]))).toMatchObject({ extracted: 1, stillPending: 1, pendingReason: "Gemini's daily quota is used up" });
    expect(waits).toEqual([1]);
    expect(await inRounds(new FakeLlm([answer(g5)]))).toMatchObject({ extracted: 1, stillPending: 0 });
  });

  it("tries timeouts and invalid answers again in later rounds, with growing waits", async () => {
    await addPost(text("45,000"), 1);
    await addPost("HP EliteBook 840 G6 50,000", 2);
    waits.length = 0;
    const llm = new FakeLlm([
      new TransientLlmError("timeout"), "junk", "junk", // round 1
      new TransientLlmError("timeout"), "junk", "junk", // round 2
      answer({ ...g5, price_etb: 45000 }), answer({ brand: "HP", model: "EliteBook 840 G6", price_etb: 50000 }), // round 3
    ]);
    expect(await inRounds(llm)).toMatchObject({ extracted: 2, failed: 0, stillPending: 0, inserted: 2 });
    expect(waits.filter((w) => w >= 1000)).toEqual([1000, 2000]);
    expect(await statuses()).toEqual(Array(2).fill({ status: "EXTRACTED", error: null }));
  });

  it("gives up after the last round: invalid stays FAILED for good, unanswered stays PENDING", async () => {
    await addPost(text("ask"), 1);
    await addPost(text("45,000"), 2);
    const invented = () => answer({ ...g5, price_etb: 45000 }); // not in the first post: never accepted, in any round
    const llm = new FakeLlm((user) => (user.includes("ask") ? invented() : new TransientLlmError("Gemini HTTP 503")));
    expect(await inRounds(llm)).toMatchObject({ extracted: 0, failed: 1, stillPending: 1, pendingReason: "Gemini HTTP 503" });
    expect(llm.requests.filter((r) => r.user.includes("ask"))).toHaveLength(6); // two per round
    expect((await statuses()).map((s) => s.status)).toEqual(["FAILED", "PENDING"]);
    expect(await listings()).toEqual([]);
    expect(await inRounds(new FakeLlm([answer({ ...g5, price_etb: 45000 })]))).toMatchObject({ extracted: 1, failed: 0 });
    expect((await statuses())[0]).toMatchObject({ status: "FAILED", error: expect.stringContaining("not in the advert") });
  });

  it("ends a round early when Gemini is down, and takes up every post in the next", async () => {
    for (let day = 1; day <= 5; day += 1) await addPost(text("45,000"), day);
    let calls = 0;
    const llm = new FakeLlm(() => ((calls += 1) <= 3 ? new TransientLlmError("down") : answer(g5)));
    expect(await inRounds(llm)).toMatchObject({ extracted: 5, stillPending: 0 });
    expect(calls).toBe(8);
  });

  it("a refused request stops the run, but one refused post does not", async () => {
    await addPost("strange", 1);
    await addPost(text("45,000"), 2);
    await expect(inRounds(new FakeLlm([new BadRequestError("schema")]))).rejects.toThrow("schema");
    expect((await statuses()).map((s) => s.status)).toEqual(["PENDING", "PENDING"]);
    await db.query("UPDATE raw_posts SET posted_at = '2026-12-23' WHERE id = 1"); // now second in line
    const llm = new FakeLlm((user) => (user.includes("strange") ? new BadRequestError("text") : answer(g5)));
    expect(await inRounds(llm)).toMatchObject({ extracted: 1, failed: 1 });
  });

  it("several posts per request: saves each result, and asks alone about the ones that are not usable", async () => {
    const texts = [text("45,000"), "HP EliteBook 840 G6 50,000", "Merry Christmas", text("46,000")];
    for (const [i, t] of texts.entries()) await addPost(t, i + 1, `shop_${i}`);
    const g6 = answer({ brand: "HP", model: "EliteBook 840 G6", price_etb: 50000 });
    const llm = new FakeLlm((user) => {
      const asked = JSON.parse(user.split("\n")[0]!);
      if (typeof asked === "string") return g6;
      return { results: asked.map(({ id, text: t }: { id: number; text: string }) => ({
        id, ...(t.includes("Merry") ? notAListing : t.includes("G6") ? answer({ brand: "HP", model: "EliteBook 840 G6", price_etb: 45000 }) : answer({ ...g5, price_etb: t.includes("46") ? 46000 : 45000 })),
      })) };
    });
    waits.length = 0;
    const result = await processPending(db, llm, {
      categories: ["LAPTOP"], stores: new Map(), delayMs: 1, cooldownMs: 99, retry: testRetry, postsPerRequest: 3, sleep: async (ms) => void waits.push(ms), log: () => {},
    });
    expect(result).toMatchObject({ extracted: 3, skipped: 1, failed: 0, stillPending: 0 });
    expect((await listings()).map((l) => [l.seller_key, l.price_etb])).toEqual([["telegram:shop_0", 45000], ["telegram:shop_1", 50000], ["telegram:shop_3", 46000]]);
    expect(llm.requests).toHaveLength(3); // three together, one alone, then the last batch
    expect(waits).toEqual([1, 1]);
  });

  it("a failed batch request leaves no post behind", async () => {
    for (let day = 1; day <= 4; day += 1) await addPost(text("45,000"), day);
    const llm = new FakeLlm([new TransientLlmError("timeout"), "unreadable", ...Array(4).fill(answer(g5))]);
    expect(await processPending(db, llm, {
      categories: ["LAPTOP"], stores: new Map(), delayMs: 1, cooldownMs: 99, retry: testRetry, postsPerRequest: 4, sleep: async () => {}, log: () => {},
    })).toMatchObject({ extracted: 4, stillPending: 0 });
  });

  it("a timeout leaves only that post pending; a wrong setup stops the run", async () => {
    await addPost(text("45,000"), 1);
    await addPost(text("45,000"), 2);
    expect(await process(new FakeLlm([new TransientLlmError("timeout"), answer(g5)]))).toMatchObject({ extracted: 1, stillPending: 1 });
    await expect(process(new FakeLlm([new LlmSetupError("no such model")]))).rejects.toThrow(LlmSetupError);
  });
});
