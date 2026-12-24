import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "./db.ts";
import { buildEmbeddingText, embedMissing } from "./embed.ts";
import { answer, FakeLlm } from "./fakeLlm.ts";
import { QuotaExhaustedError } from "./llm.ts";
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
  const quiet = { delayMs: 0, sleep: async () => {}, log: () => {} };

  it("fills missing vectors in batches, survives a quota error, and does nothing the second time", async () => {
    for (let i = 1; i <= 3; i += 1) {
      await db.query("INSERT INTO raw_posts (source, channel, seller_key, url, text_redacted) VALUES ('telegram','shop_a','telegram:shop_a',$1,$2)", [`https://t.me/shop_a/${i}`, `Dell ${i}00`]);
    }
    await processPending(db, new FakeLlm([1, 2, 3].map((i) => answer({ brand: "Dell", model: `${i}00` }))), { ...quiet, categories: ["LAPTOP"], stores: new Map(), cooldownMs: 0 });

    const limited = new FakeLlm();
    limited.embed = async () => { throw new QuotaExhaustedError("limit"); };
    expect(await embedMissing(db, limited, quiet)).toEqual({ embedded: 0, missing: 3 });

    const llm = new FakeLlm();
    expect(await embedMissing(db, llm, { ...quiet, batchSize: 2 })).toEqual({ embedded: 3, missing: 0 });
    expect(llm.embedded.map((b) => b.length)).toEqual([2, 1]);
    expect(await embedMissing(db, llm, quiet)).toEqual({ embedded: 0, missing: 0 });
    const { rows } = await db.query("SELECT vector_dims(embedding) AS dims, embedding_model FROM listings");
    expect(rows).toEqual(Array(3).fill({ dims: 768, embedding_model: "fake-embed" }));
  });
});
