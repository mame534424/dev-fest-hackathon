import type { ExtractedItem } from "./contract.ts";
import { type Db, isConnectionError } from "./db.ts";
import { BadRequestError, type Llm, LlmSetupError, QuotaExhaustedError } from "./llm.ts";
import type { RoundPolicy } from "./process.ts";
import { describeError, growingWait, realSleep, seconds, type Sleep } from "./retry.ts";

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
  /** How long to wait for a per-minute limit when Gemini doesn't say. */
  cooldownMs: number;
  retry: RoundPolicy;
  batchSize?: number;
  sleep?: Sleep;
  log?: (message: string) => void;
}

export interface EmbedSummary {
  embedded: number;
  missing: number;
  /** Why listings still have no vector, or null if all have one. */
  missingReason: string | null;
}

/**
 * Forgets every vector, so that embedMissing() makes them all again: needed when the text sent to the model
 * changes but the model's name does not. If a quota stops that, the next normal run does the rest.
 */
export async function clearEmbeddings(db: Db): Promise<number> {
  const result = await db.query("UPDATE listings SET embedding = NULL, embedding_model = NULL WHERE embedding IS NOT NULL OR embedding_model IS NOT NULL");
  return result.rowCount ?? 0;
}

/**
 * Embeds listings that have no vector, or one from another model. Batches that fail are tried again in later
 * rounds, in smaller batches and at last one by one, so one bad listing can't block the others.
 * Whatever is left keeps a null vector for the next run.
 */
export async function embedMissing(db: Db, llm: Llm, options: EmbedOptions): Promise<EmbedSummary> {
  const { delayMs, cooldownMs, retry, batchSize = 20, log = console.log } = options;
  const sleep = options.sleep ?? realSleep;
  const { rows } = await db.query<EmbeddingInput & { id: number }>(
    `SELECT l.id, p.category, p.brand, p.model, p.specs, l.condition
     FROM listings l JOIN products p ON p.id = l.product_id
     WHERE l.embedding IS NULL OR l.embedding_model IS DISTINCT FROM $1 ORDER BY l.id`,
    [llm.embedModel],
  );
  let embedded = 0;
  let missingReason: string | null = null;
  let refused: BadRequestError | null = null;
  let queue = rows;
  let outOfQuota = false;

  for (let round = 1; round <= retry.rounds && queue.length > 0 && !outOfQuota; round += 1) {
    const size = round === 1 ? batchSize : round === retry.rounds ? 1 : Math.ceil(batchSize / 4 ** (round - 1));
    if (round > 1) {
      const wait = growingWait(round - 1, retry.firstWaitMs, retry.maxWaitMs);
      log(`embed: round ${round} of ${retry.rounds} for ${queue.length} listings, ${size} at a time, in ${seconds(wait)}`);
      await sleep(wait);
    }
    const again: typeof rows = [];
    let quotaWaits = 0;
    let trouble = 0;

    for (let start = 0; start < queue.length; ) {
      const batch = queue.slice(start, start + size);
      try {
        const vectors = await llm.embed(batch.map(buildEmbeddingText), "document");
        for (const [i, row] of batch.entries()) {
          await db.query("UPDATE listings SET embedding = $1::vector, embedding_model = $2 WHERE id = $3", [
            toVector(vectors[i]!), llm.embedModel, row.id,
          ]);
        }
        embedded += batch.length;
        quotaWaits = 0;
        trouble = 0;
      } catch (err) {
        if (isConnectionError(err) || (err instanceof LlmSetupError && !(err instanceof BadRequestError))) throw err;
        if (err instanceof QuotaExhaustedError) {
          if (err.daily || quotaWaits >= retry.quotaWaits) {
            missingReason = err.daily ? "Gemini's daily quota is used up" : "Gemini's quota is used up";
            outOfQuota = true;
            break;
          }
          quotaWaits += 1;
          await sleep(err.retryAfterMs ?? cooldownMs);
          continue; // same batch again
        }
        if (err instanceof BadRequestError) refused = err;
        missingReason = describeError(err);
        log(`embed: ${batch.length} listings failed: ${missingReason}`);
        again.push(...batch);
        if ((trouble += 1) >= retry.endRoundAfterFailures) {
          again.push(...queue.slice(start + size));
          break;
        }
      }
      start += size;
      if (start < queue.length) await sleep(delayMs);
    }
    queue = again;
  }

  // Not one listing was accepted: our request is wrong, not the listings.
  if (embedded === 0 && refused) throw refused;
  const missing = rows.length - embedded;
  if (missing === 0) missingReason = null;
  log(`embed: ${embedded} of ${rows.length} listings embedded${missingReason ? ` (${missingReason})` : ""}`);
  return { embedded, missing, missingReason };
}
