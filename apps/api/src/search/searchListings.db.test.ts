import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { KeysRejectedError, LLMTransientError, QuotaExhaustedError } from "../ai/errors.ts";
import type { SearchFilters } from "./filters.ts";
import { searchFiltersSchema } from "./filters.ts";
import { createSearchService, SEMANTIC_CANDIDATE_CAP } from "./searchListings.ts";
import { axis, createTestDatabase, MODEL, NOW, type TestDatabase } from "./testDb.ts";

// A small market. The question's vector is axis(); a listing at N degrees has similarity cos(N).
let db: TestDatabase;
const id: Record<string, number> = {};

beforeAll(async () => {
  db = await createTestDatabase();
  const L = db.add;
  id["A"] = await L({ brand: "HP", model: "EliteBook 840 G5", specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256 }, price: 45000, condition: "USED", daysAgo: 2, at: 10, location: "Bole", claims: { battery: "90%" } });
  id["B"] = await L({ brand: "Dell", model: "Latitude 7490", specs: { ram_gb: 16, storage_gb: 512 }, price: 52000, condition: "UNKNOWN", daysAgo: 5, at: 20 });
  id["C"] = await L({ brand: "Lenovo", model: "ThinkPad T480", specs: { ram_gb: 8, storage_gb: 256 }, price: 40000, condition: "USED", daysAgo: 40, at: 30 });
  id["D"] = await L({ brand: "Apple", model: "MacBook Air M1", specs: { ram_gb: 8, storage_gb: 256 }, price: 95000, condition: "NEW", daysAgo: 3, at: 15 });
  id["E"] = await L({ brand: "Asus", model: "VivoBook 15", specs: { ram_gb: 8, storage_gb: 256 }, price: 38000, condition: "NEW", daysAgo: 1, at: 80, store: { name: "Asus Shop" } });
  id["F"] = await L({ brand: "Lenovo", model: "ThinkPad X1", specs: { ram_gb: 16 }, price: null, negotiable: true, condition: "UNKNOWN", daysAgo: 9, at: 12 });
  id["G"] = await L({ brand: "HP", model: "ProBook 450", specs: {}, price: 30000, condition: "USED", daysAgo: 20, at: 25 });
  id["H"] = await L({ brand: "HP", model: "ZBook", specs: { ram_gb: 32 }, price: 20000, condition: "USED", daysAgo: 1, at: 0, availability: "SOLD" });
  id["I"] = await L({ brand: "Dell", model: "XPS 13", specs: { ram_gb: 16 }, price: 21000, condition: "USED", daysAgo: 1, at: 1, availability: "UNAVAILABLE" });
  id["J"] = await L({ brand: "Samsung", model: "Galaxy A54", category: "PHONE", specs: { ram_gb: 8, storage_gb: 128 }, price: 25000, condition: "USED", daysAgo: 4, at: 35 });
  id["K"] = await L({ brand: "Acer", model: "Aspire 5", specs: {}, price: 33000, condition: "USED", daysAgo: null, at: 40 });
  id["L"] = await L({ brand: "Toshiba", model: "Satellite", specs: {}, price: 28000, condition: "USED", daysAgo: 6 });
  id["M"] = await L({ brand: "MSI", model: "Modern 14", specs: { ram_gb: "16GB" }, price: 60000, condition: "USED", daysAgo: 7, at: 5, embeddingModel: "older-model" });
}, 120_000);

afterAll(() => db.close());

// Looked up when called: the ids only exist after beforeAll has created the listings.
const nameOf = (listingId: number) => Object.entries(id).find(([, value]) => value === listingId)?.[0];
const names = (listings: { id: number }[]) => listings.map((l) => nameOf(l.id));
const sortedNames = (listings: { id: number }[]) => names(listings).sort();

function service(overrides: Partial<Parameters<typeof createSearchService>[0]> = {}) {
  return createSearchService({
    sql: db.sql,
    embedModel: MODEL,
    embedQuery: async () => axis(),
    now: () => NOW,
    logger: { warn: () => {} },
    ...overrides,
  });
}
const filters = (input: Record<string, unknown> = {}): SearchFilters => searchFiltersSchema.parse(input);
const search = (input: Record<string, unknown> = {}, overrides = {}) => service(overrides)(filters(input));

describe("what is searchable", () => {
  it("leaves out sold and unavailable listings, keeps active and unknown", async () => {
    const result = await search({ limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["A", "B", "C", "D", "E", "F", "G", "J", "K", "L", "M"]);
    expect(result.total).toBe(11);
  });
});

describe("budget is a hard limit", () => {
  it("never returns a listing above the maximum, and never one without a price", async () => {
    const result = await search({ budget_max: 50000, limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["A", "C", "E", "G", "J", "K", "L"]);
    for (const l of result.listings) {
      expect(l.priceEtb).not.toBeNull();
      expect(l.priceEtb as number).toBeLessThanOrEqual(50000);
    }
  });

  it("includes a listing priced exactly at the maximum or minimum", async () => {
    expect(sortedNames((await search({ budget_max: 45000, category: "laptop", limit: 50 })).listings)).toContain("A");
    expect(sortedNames((await search({ budget_min: 45000, budget_max: 45000, limit: 50 })).listings)).toEqual(["A"]);
  });

  it("applies a minimum budget too", async () => {
    const result = await search({ budget_min: 52000, limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["B", "D", "M"]);
  });

  it("holds even when the best semantic match is over budget", async () => {
    // D (MacBook, 95,000) is far closer to the question than E (38,000), but is over the budget.
    const result = await search({ query: "macbook", budget_max: 50000, limit: 50 });
    expect(names(result.listings)).not.toContain("D");
    expect(names(result.listings)).not.toContain("F");
    expect(result.meta.ranking).toBe("semantic");
    for (const l of result.listings) expect(l.priceEtb as number).toBeLessThanOrEqual(50000);
  });

  it("shows listings without a price when no budget is given", async () => {
    expect(names((await search({ limit: 50 })).listings)).toContain("F");
  });
});

describe("other hard filters", () => {
  it("filters by category", async () => {
    expect(names((await search({ category: "phone" })).listings)).toEqual(["J"]);
    expect(sortedNames((await search({ category: "LAPTOP", limit: 50 })).listings)).not.toContain("J");
  });

  it("matches the brand without regard to case", async () => {
    expect(sortedNames((await search({ brand: "hP", limit: 50 })).listings)).toEqual(["A", "G"]);
  });

  it("passes listings whose condition is not stated, and reports how many", async () => {
    const result = await search({ condition: "new", limit: 50 });
    // NEW: D, E. Not stated: B, F. USED listings are excluded.
    expect(sortedNames(result.listings)).toEqual(["B", "D", "E", "F"]);
    expect(result.meta.conditionNotStated).toBe(2);
  });

  it("accepts several conditions", async () => {
    const result = await search({ condition: "new,used", limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["A", "B", "C", "D", "E", "F", "G", "J", "K", "L", "M"]);
  });

  it("does not report a condition count when there is no condition filter", async () => {
    expect((await search()).meta.conditionNotStated).toBeNull();
  });
});

describe("specs that a post does not state", () => {
  it("leaves out listings that do not state the RAM, and says how many it hid", async () => {
    const result = await search({ min_ram_gb: 16, limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["A", "B", "F"]);
    // G, K, L state no RAM; M says "16GB" as text, which is not a number, so it counts as unknown too.
    expect(result.meta.hiddenBySpecUnknown).toBe(4);
  });

  it("never lets a listing with too little RAM through", async () => {
    const result = await search({ min_ram_gb: 16, include_unstated_specs: true, limit: 50 });
    expect(names(result.listings)).not.toContain("C"); // 8 GB
    expect(names(result.listings)).not.toContain("D");
  });

  it("includes the unstated ones only when asked to, and then hides none", async () => {
    const result = await search({ min_ram_gb: 16, include_unstated_specs: true, limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["A", "B", "F", "G", "K", "L", "M"]);
    expect(result.meta.hiddenBySpecUnknown).toBe(0);
  });

  it("combines RAM and storage: both must pass or be unstated for the hidden count", async () => {
    const result = await search({ min_ram_gb: 16, min_storage_gb: 512, limit: 50 });
    expect(sortedNames(result.listings)).toEqual(["B"]); // A has only 256 GB: a known mismatch
    // F (storage unstated), G, K, L, M (nothing usable stated) are hidden. A is not: it fails for sure.
    expect(result.meta.hiddenBySpecUnknown).toBe(5);
  });

  it("counts nothing hidden when no spec filter is used", async () => {
    expect((await search()).meta.hiddenBySpecUnknown).toBe(0);
  });
});

describe("order without a question: newest first", () => {
  it("sorts by post date, newest first, and puts undated posts last", async () => {
    const result = await search({ category: "laptop", limit: 50 });
    // Days ago: E 1, A 2, D 3, B 5, L 6, M 7, F 9, G 20, C 40, K has no date.
    expect(names(result.listings)).toEqual(["E", "A", "D", "B", "L", "M", "F", "G", "C", "K"]);
    expect(result.meta).toMatchObject({ ranking: "freshness", rankingNote: null });
  });
});

describe("order with a question", () => {
  it("puts the closest, fresh match first and returns every listing that passed the filters", async () => {
    const result = await search({ query: "laptop for coding", category: "laptop", limit: 50 });
    expect(result.meta).toMatchObject({ ranking: "semantic", rankingNote: null });
    expect(names(result.listings)[0]).toBe("A"); // 10 degrees away, 2 days old
    expect(sortedNames(result.listings)).toEqual(["A", "B", "C", "D", "E", "F", "G", "K", "L", "M"]);
  });

  it("returns the similarity, rounded, only for listings with a usable vector", async () => {
    const result = await search({ query: "x", category: "laptop", limit: 50 });
    const byName = Object.fromEntries(result.listings.map((l) => [nameOf(l.id), l.similarity]));
    expect(byName["A"]).toBeCloseTo(Math.cos((10 * Math.PI) / 180), 3);
    expect(byName["E"]).toBeCloseTo(Math.cos((80 * Math.PI) / 180), 3);
    expect(byName["L"]).toBeNull(); // no vector
    expect(byName["M"]).toBeNull(); // vector from a different model: not comparable
  });

  it("does not hide listings that have no vector or a vector from another model", async () => {
    const result = await search({ query: "x", brand: "toshiba" });
    expect(names(result.listings)).toEqual(["L"]);
    const other = await search({ query: "x", brand: "msi" });
    expect(names(other.listings)).toEqual(["M"]);
  });

  it("is deterministic for the same input", async () => {
    const first = names((await search({ query: "x", limit: 50 })).listings);
    const second = names((await search({ query: "x", limit: 50 })).listings);
    expect(second).toEqual(first);
  });

  it("reports ranking as semantic, with no listings, when nothing matches the filters", async () => {
    const result = await search({ query: "x", budget_max: 1 });
    expect(result.listings).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.meta).toMatchObject({ ranking: "semantic", rankingNote: null });
  });

  it("pages through the ranked list without repeating or skipping", async () => {
    const all = names((await search({ query: "x", limit: 50 })).listings);
    const pages = [
      ...names((await search({ query: "x", limit: 4, offset: 0 })).listings),
      ...names((await search({ query: "x", limit: 4, offset: 4 })).listings),
      ...names((await search({ query: "x", limit: 4, offset: 8 })).listings),
    ];
    expect(pages).toEqual(all);
  });

  it("caps the ranked candidates at a few hundred", () => {
    expect(SEMANTIC_CANDIDATE_CAP).toBe(300);
  });
});

describe("when the question cannot be embedded", () => {
  const newestOrder = async () => names((await search({ category: "laptop", limit: 50 })).listings);

  it.each([
    ["out of quota", new QuotaExhaustedError("all paused", 30_000)],
    ["keys rejected", new KeysRejectedError("rejected")],
    ["a timeout", new LLMTransientError("failed twice")],
  ])("falls back to newest-first when Gemini is %s, and says so", async (_label, error) => {
    const warn = vi.fn();
    const result = await search({ query: "x", category: "laptop", limit: 50 }, { embedQuery: async () => Promise.reject(error), logger: { warn } });
    expect(names(result.listings)).toEqual(await newestOrder());
    expect(result.meta).toMatchObject({ ranking: "freshness", rankingNote: "unavailable" });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("keeps every filter when it falls back", async () => {
    const result = await search(
      { query: "x", budget_max: 50000, limit: 50 },
      { embedQuery: async () => Promise.reject(new QuotaExhaustedError("x", 1)) },
    );
    for (const l of result.listings) expect(l.priceEtb as number).toBeLessThanOrEqual(50000);
  });

  it("falls back when the vector has the wrong size", async () => {
    const result = await search({ query: "x" }, { embedQuery: async () => [1, 2, 3] });
    expect(result.meta).toMatchObject({ ranking: "freshness", rankingNote: "unavailable" });
  });

  it("says not_configured when there is no embedding model or no embedder", async () => {
    expect((await search({ query: "x" }, { embedQuery: undefined })).meta.rankingNote).toBe("not_configured");
    expect((await search({ query: "x" }, { embedModel: undefined })).meta.rankingNote).toBe("not_configured");
  });

  it("does not hide a bug: an error that is not an LLM error is raised", async () => {
    await expect(search({ query: "x" }, { embedQuery: async () => { throw new TypeError("bug"); } })).rejects.toThrow("bug");
  });

  it("never calls the embedder when there is no question", async () => {
    const embedQuery = vi.fn(async () => axis());
    await search({ category: "laptop" }, { embedQuery });
    expect(embedQuery).not.toHaveBeenCalled();
  });
});

describe("paging", () => {
  it("returns the page, the total across pages, and the paging used", async () => {
    const result = await search({ limit: 3, offset: 3 });
    expect(result.listings).toHaveLength(3);
    expect(result).toMatchObject({ total: 11, limit: 3, offset: 3 });
  });

  it("keeps the total right for a page past the end", async () => {
    const result = await search({ limit: 5, offset: 20 });
    expect(result.listings).toEqual([]);
    expect(result.total).toBe(11);
  });

  it("does not repeat or skip listings across pages", async () => {
    const seen = [
      ...names((await search({ limit: 4, offset: 0 })).listings),
      ...names((await search({ limit: 4, offset: 4 })).listings),
      ...names((await search({ limit: 4, offset: 8 })).listings),
    ];
    expect(new Set(seen).size).toBe(11);
  });
});

describe("what a card contains", () => {
  it("has the facts from the database and the link to the original post", async () => {
    const { listings } = await search({ brand: "hp", model: undefined, query: undefined, limit: 50 });
    const a = listings.find((l) => l.id === id["A"])!;
    expect(a).toMatchObject({
      title: "HP EliteBook 840 G5",
      category: "LAPTOP",
      specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256 },
      priceEtb: 45000,
      priceNegotiable: false,
      condition: "USED",
      location: "Bole",
      sellerClaims: { battery: "90%" },
      store: null,
      source: "telegram",
      url: expect.stringMatching(/^https:\/\/t\.me\/channel_\d+\/\d+$/),
      freshness: { label: "recent", ageDays: 2 },
    });
    expect(a.postedAt).toBe("2026-12-23T12:00:00.000Z");
  });

  it("shows what is unknown as null or empty, never as a guess", async () => {
    const { listings } = await search({ limit: 50 });
    const f = listings.find((l) => l.id === id["F"])!;
    expect(f).toMatchObject({ priceEtb: null, priceNegotiable: true, condition: "UNKNOWN", location: null, warranty: null, sellerClaims: null });
    const k = listings.find((l) => l.id === id["K"])!;
    expect(k).toMatchObject({ postedAt: null, freshness: { label: "unknown", ageDays: null }, specs: {} });
  });

  it("only keeps plain values in specs (a stated number or text, not nested data)", async () => {
    const { listings } = await search({ brand: "msi" });
    expect(listings[0]?.specs).toEqual({ ram_gb: "16GB" });
  });

  it("includes the store when there is one", async () => {
    const { listings } = await search({ brand: "asus" });
    expect(listings[0]?.store).toEqual({ id: expect.any(Number), name: "Asus Shop", url: expect.stringContaining("t.me/") });
  });

  it("never exposes the seller key or any other private column", async () => {
    const everything = JSON.stringify(await search({ query: "x", limit: 50 }));
    for (const secret of ["seller_key", "sellerKey", "telegram:channel_", "text_redacted", "redacted text", "embedding", "price_history", "[0,"]) {
      expect(everything).not.toContain(secret);
    }
  });

  it("labels freshness from the post date using the clock it is given", async () => {
    const later = await createSearchService({ sql: db.sql, now: () => new Date(NOW.getTime() + 60 * 86_400_000) })(filters({ brand: "hp" }));
    const a = later.listings.find((l) => l.id === id["A"])!;
    expect(a.freshness).toEqual({ label: "possibly_outdated", ageDays: 62 });
  });
});

describe("safety", () => {
  it("treats a hostile brand as text, not as SQL", async () => {
    const result = await search({ brand: "x'; DROP TABLE listings; --" });
    expect(result.listings).toEqual([]);
    const count = await db.sql.query<{ n: number }>("SELECT count(*)::int AS n FROM listings");
    expect(count[0]?.n).toBe(13);
  });

  it("treats LIKE wildcards in the brand as plain characters", async () => {
    expect((await search({ brand: "%" })).listings).toEqual([]);
  });

  it("passes the question to the embedder only, never into SQL", async () => {
    const embedQuery = vi.fn(async (_text: string) => axis());
    const result = await search({ query: "'); DELETE FROM listings; --" }, { embedQuery });
    expect(embedQuery).toHaveBeenCalledWith("'); DELETE FROM listings; --");
    expect(result.total).toBe(11);
  });
});

describe("seed data (npm run db:seed)", () => {
  it("is shown in development but left out when excludeSeed is on (production)", async () => {
    const seedDb = await createTestDatabase();
    await seedDb.add({ brand: "Real", price: 40000, at: 10 });
    await seedDb.add({ brand: "Fake", price: 41000, at: 5, source: "seed" });
    await seedDb.add({ brand: "Fake", model: "Two", price: null, source: "seed", specs: {} });
    const make = (excludeSeed: boolean) =>
      createSearchService({ sql: seedDb.sql, embedModel: MODEL, embedQuery: async () => axis(), now: () => NOW, excludeSeed, logger: { warn: () => {} } });

    const dev = await make(false)(filters({ limit: 50 }));
    expect(dev.total).toBe(3);

    for (const input of [{ limit: 50 }, { query: "x", limit: 50 }, { min_ram_gb: 8, limit: 50 }]) {
      const prod = await make(true)(filters(input));
      expect(prod.listings.map((l) => l.brand)).not.toContain("Fake");
      expect(JSON.stringify(prod)).not.toContain("seed://");
    }
    expect((await make(true)(filters({ min_ram_gb: 8 }))).meta.hiddenBySpecUnknown).toBe(1); // only the real one
    await seedDb.close();
  }, 60_000);
});
