import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "./db.ts";
import { buildEmbeddingText, clearEmbeddings, embedMissing } from "./embed.ts";
import { answer, FakeLlm, testRetry } from "./fakeLlm.ts";
import { BadRequestError, LlmSetupError, QuotaExhaustedError, TransientLlmError } from "./llm.ts";
import { processPending } from "./process.ts";
import { createTestDb, testDatabaseUrl } from "./testDb.ts";

describe("buildEmbeddingText", () => {
  it("uses the clean fields", () => {
    expect(buildEmbeddingText({
      category: "LAPTOP", brand: "HP", model: "EliteBook 840 G5", condition: "USED",
      specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 1024, gpu: "RTX 3050", screen_in: 14 },
    })).toBe("HP EliteBook 840 G5 laptop, i5-8350U, 16 GB RAM, 1 TB storage, RTX 3050 graphics, 14 inch screen, used");
  });
  it("leaves unknowns out", () => {
    const text = buildEmbeddingText({ category: "PHONE", brand: "Samsung", model: null, condition: "UNKNOWN", specs: { ram_gb: null, storage_gb: 128 } });
    expect(text).toBe("Samsung phone, 128 GB storage");
  });
});

describe.skipIf(!testDatabaseUrl)("embedMissing with a real database", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await createTestDb()));
  afterAll(() => drop());
  const quiet = { delayMs: 0, cooldownMs: 0, retry: testRetry, sleep: async () => {}, log: () => {} };

  it("fills missing vectors in batches, survives a quota error, and does nothing the second time", async () => {
    for (let i = 1; i <= 3; i += 1) {
      await db.query("INSERT INTO raw_posts (source, channel, seller_key, url, text_redacted) VALUES ('telegram','shop_a','telegram:shop_a',$1,$2)", [`https://t.me/shop_a/${i}`, `Dell ${i}00`]);
    }
    await processPending(db, new FakeLlm([1, 2, 3].map((i) => answer({ brand: "Dell", model: `${i}00` }))), { ...quiet, categories: ["LAPTOP"], stores: new Map() });

    const limited = new FakeLlm();
    limited.embed = async () => { throw new QuotaExhaustedError("limit"); };
    expect(await embedMissing(db, limited, quiet)).toMatchObject({ embedded: 0, missing: 3, missingReason: "Gemini's quota is used up" });

    const llm = new FakeLlm();
    expect(await embedMissing(db, llm, { ...quiet, batchSize: 2 })).toEqual({ embedded: 3, missing: 0, missingReason: null });
    expect(llm.embedded.map((b) => b.length)).toEqual([2, 1]);
    expect(llm.roles).toEqual(["document", "document"]);
    expect(await embedMissing(db, llm, quiet)).toEqual({ embedded: 0, missing: 0, missingReason: null });
    const { rows } = await db.query("SELECT vector_dims(embedding) AS dims, embedding_model FROM listings");
    expect(rows).toEqual(Array(3).fill({ dims: 768, embedding_model: "fake-embed" }));
  });

  const clear = () => db.query("UPDATE listings SET embedding = NULL, embedding_model = NULL");

  it("makes every vector again after clearing, and a quota stop is finished by the next run", async () => {
    const llm = new FakeLlm();
    await embedMissing(db, llm, quiet);
    expect(await clearEmbeddings(db)).toBe(3);
    const embed = llm.embed.bind(llm);
    let calls = 0;
    llm.embed = async (texts, role) => {
      if ((calls += 1) === 2) throw new QuotaExhaustedError("limit", { daily: true });
      return embed(texts, role);
    };
    expect(await embedMissing(db, llm, { ...quiet, batchSize: 2 })).toMatchObject({ embedded: 2, missing: 1 });
    expect(await embedMissing(db, llm, quiet)).toEqual({ embedded: 1, missing: 0, missingReason: null });
  });

  it("tries a failed batch again in smaller ones, so one bad listing does not block the others", async () => {
    for (const error of [new TransientLlmError("Gemini HTTP 500"), new BadRequestError("bad text")]) {
      await clear();
      const llm = new FakeLlm();
      const embed = llm.embed.bind(llm);
      llm.embed = async (texts, role) => {
        if (texts.some((t) => t.includes("200"))) throw error;
        return embed(texts, role);
      };
      expect(await embedMissing(db, llm, quiet)).toMatchObject({ embedded: 2, missing: 1, missingReason: error.message });
    }
  });

  it("waits out a per-minute limit, and stops at once on a daily one or a wrong setup", async () => {
    await clear();
    const waits: number[] = [];
    const options = { ...quiet, sleep: async (ms: number) => void waits.push(ms) };
    const failing = (error: Error, times = Infinity) => {
      const llm = new FakeLlm();
      const embed = llm.embed.bind(llm);
      let calls = 0;
      llm.embed = async (texts, role) => {
        if ((calls += 1) <= times) throw error;
        return embed(texts, role);
      };
      return { llm, calls: () => calls };
    };
    const daily = failing(new QuotaExhaustedError("limit", { daily: true, retryAfterMs: 1 }));
    expect(await embedMissing(db, daily.llm, options)).toMatchObject({ missing: 3, missingReason: "Gemini's daily quota is used up" });
    expect(daily.calls()).toBe(1);
    const wrong = failing(new LlmSetupError("no such model"));
    await expect(embedMissing(db, wrong.llm, options)).rejects.toThrow("no such model");
    expect(wrong.calls()).toBe(1);
    await expect(embedMissing(db, failing(new BadRequestError("refused")).llm, options)).rejects.toThrow("refused");
    waits.length = 0;
    const minute = failing(new QuotaExhaustedError("limit", { retryAfterMs: 7000 }), 1);
    expect(await embedMissing(db, minute.llm, options)).toMatchObject({ embedded: 3, missing: 0 });
    expect(waits).toEqual([7000]);
  });
});
