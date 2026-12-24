import type { ExtractedItem } from "./contract.ts";
import type { Db } from "./db.ts";
import { type Llm, LlmSetupError, QuotaExhaustedError } from "./llm.ts";

export interface EmbeddingInput {
  category: ExtractedItem["category"];
  brand: string | null;
  model: string | null;
  specs: ExtractedItem["specs"];
  condition: ExtractedItem["condition"];
}

const NOUN = { LAPTOP: "laptop", PHONE: "phone", TV: "TV" } as const;
const CONDITION = { NEW: "new", USED: "used", REFURBISHED: "refurbished", UNKNOWN: null } as const;

/** Built from the clean fields only, never from the post, so no contact can get in. Unknowns are left out. */
export function buildEmbeddingText({ category, brand, model, specs, condition }: EmbeddingInput): string {
  const has = (v: unknown): v is string | number => typeof v === "number" || (typeof v === "string" && v !== "");
  const size = (gb: number) => (gb >= 1024 && gb % 1024 === 0 ? `${gb / 1024} TB` : `${gb} GB`);
  const parts = [
    [brand, model, NOUN[category]].filter(Boolean).join(" "),
    has(specs.cpu) && String(specs.cpu),
    typeof specs.ram_gb === "number" && `${size(specs.ram_gb)} RAM`,
    typeof specs.storage_gb === "number" && `${size(specs.storage_gb)} storage`,
    has(specs.gpu) && `${specs.gpu} graphics`,
    has(specs.screen_in) && `${specs.screen_in} inch screen`,
    has(specs.resolution) && String(specs.resolution),
    has(specs.camera_mp) && `${specs.camera_mp} MP camera`,
    has(specs.battery_mah) && `${specs.battery_mah} mAh battery`,
    specs.smart === true && "smart TV",
    CONDITION[condition],
  ];
  return parts.filter(Boolean).join(", ");
}

export const toVector = (values: number[]) => `[${values.join(",")}]`;

export interface EmbedOptions {
  delayMs: number;
  batchSize?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

/** Embeds listings that have no vector, or one from another model. A failure leaves the vector null for the next run. */
export async function embedMissing(db: Db, llm: Llm, options: EmbedOptions): Promise<{ embedded: number; missing: number }> {
  const { delayMs, batchSize = 20, log = console.log } = options;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const { rows } = await db.query<EmbeddingInput & { id: number }>(
    `SELECT l.id, p.category, p.brand, p.model, p.specs, l.condition
     FROM listings l JOIN products p ON p.id = l.product_id
     WHERE l.embedding IS NULL OR l.embedding_model IS DISTINCT FROM $1 ORDER BY l.id`,
    [llm.embedModel],
  );
  let embedded = 0;
  for (let start = 0; start < rows.length; start += batchSize) {
    if (start > 0) await sleep(delayMs);
    const batch = rows.slice(start, start + batchSize);
    try {
      const vectors = await llm.embed(batch.map(buildEmbeddingText));
      for (const [i, row] of batch.entries()) {
        await db.query("UPDATE listings SET embedding = $1::vector, embedding_model = $2 WHERE id = $3", [
          toVector(vectors[i]!), llm.embedModel, row.id,
        ]);
        embedded += 1;
      }
    } catch (err) {
      if (err instanceof LlmSetupError) throw err;
      log(`embed: ${batch.length} listings left for the next run: ${(err as Error).message}`);
      if (err instanceof QuotaExhaustedError) break;
    }
  }
  log(`embed: ${embedded} of ${rows.length} listings embedded`);
  return { embedded, missing: rows.length - embedded };
}
