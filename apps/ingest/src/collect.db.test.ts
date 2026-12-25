import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectAll, savedTexts } from "./collect.ts";
import type { CollectedPost, Collector } from "./contract.ts";
import type { Db } from "./db.ts";
import { createTestDb, testDatabaseUrl } from "./testDb.ts";

const phone = "09" + "1".repeat(8);
const post = (id: number, text: string): CollectedPost => ({
  source: "telegram", channel: "shop_a", url: `https://t.me/shop_a/${id}`, text,
  postedAt: new Date("2026-12-20T21:30:00Z"), sellerKey: "telegram:shop_a", sourceAdId: String(id),
});
const source = (posts: CollectedPost[]): Collector => ({ source: "telegram", collect: async () => posts });
const broken: Collector = { source: "broken", collect: async () => { throw new Error("site down"); } };

describe.skipIf(!testDatabaseUrl)("collectAll with a real database", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await createTestDb()));
  afterAll(() => drop());

  it("stores redacted posts, survives a failing source, and adds nothing the second time", async () => {
    const quiet = () => {};
    const good = source([post(1, `HP 840 45,000 call ${phone} @shop_owner`), post(2, "Dell 7490")]);
    expect(await collectAll(db, [broken, good], quiet)).toEqual({ collected: 2, added: 2, edited: 0, failed: 0, incomplete: ["broken"] });
    expect(await collectAll(db, [good], quiet)).toEqual({ collected: 2, added: 0, edited: 0, failed: 0, incomplete: [] });

    const { rows } = await db.query("SELECT text_redacted, status, posted_at FROM raw_posts ORDER BY id");
    expect(rows).toHaveLength(2);
    expect(rows[0].text_redacted).toBe("HP 840 45,000 call [contact removed] [contact removed]");
    expect(rows[0].status).toBe("PENDING");
  });

  it("stores dates as UTC whatever the machine's time zone", async () => {
    const { rows } = await db.query("SELECT posted_at::text AS raw, posted_at FROM raw_posts LIMIT 1");
    expect(rows[0].raw).toBe("2026-12-20 21:30:00");
    expect(rows[0].posted_at).toEqual(new Date("2026-12-20T21:30:00Z"));
  });

  it("puts an edited post back in line, once", async () => {
    await db.query("UPDATE raw_posts SET status = 'EXTRACTED' WHERE url LIKE '%/2'");
    const edited = source([post(2, "Dell 7490 SOLD")]);
    expect(await collectAll(db, [edited], () => {})).toEqual({ collected: 1, added: 0, edited: 1, failed: 0, incomplete: [] });
    expect(await collectAll(db, [edited], () => {})).toEqual({ collected: 1, added: 0, edited: 0, failed: 0, incomplete: [] });
    const { rows } = await db.query("SELECT text_redacted, status FROM raw_posts WHERE url LIKE '%/2'");
    expect(rows).toEqual([{ text_redacted: "Dell 7490 SOLD", status: "PENDING" }]);
  });

  it("gives back the saved texts of one source", async () => {
    expect((await savedTexts(db, "telegram")).get("https://t.me/shop_a/2")).toBe("Dell 7490 SOLD");
    expect((await savedTexts(db, "addiyon")).size).toBe(0);
  });

  it("stops when the database is gone instead of failing every post", async () => {
    let queries = 0;
    const gone = { query: async () => { queries += 1; throw Object.assign(new Error("connect"), { code: "ECONNREFUSED" }); } } as unknown as Db;
    await expect(collectAll(gone, [source([post(8, "a"), post(9, "b")])], () => {})).rejects.toThrow("connect");
    expect(queries).toBe(1);
  });

  it("keeps going when one post is invalid", async () => {
    const result = await collectAll(db, [source([{ ...post(3, "x"), url: "nope" }, post(4, "Lenovo T480")])], () => {});
    expect(result).toEqual({ collected: 2, added: 1, edited: 0, failed: 1, incomplete: [] });
  });
});
