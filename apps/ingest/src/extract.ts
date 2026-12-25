import { z } from "zod";
import { categorySchema, conditionSchema, type ExtractedItem, extractedItemSchema, PLAUSIBLE } from "./contract.ts";
import { digitsAreInText, namesCpu, priceIsInText, saysNew, saysUsed, sizeIsInText, wordsAreInText } from "./grounding.ts";
import type { Llm } from "./llm.ts";
import { batchSystemPrompt, batchUserPrompt, correctionPrompt, extractSystemPrompt, extractUserPrompt } from "./prompts/extract.ts";
import { redact } from "./redact.ts";

export type Category = z.infer<typeof categorySchema>;

const text = z.string().trim().max(200).nullable();
const size = z.number().positive().nullable();

// The shape the model must return. Flat and closed, so its JSON schema stays simple.
const modelItemSchema = z.strictObject({
  category: categorySchema,
  brand: text,
  model: text,
  cpu: text,
  ram_gb: size,
  storage_gb: size,
  gpu: text,
  screen_in: size,
  camera_mp: size,
  battery_mah: size,
  resolution: text,
  smart: z.boolean().nullable(),
  condition: conditionSchema,
  price_etb: z.number().int().positive().nullable(),
  price_negotiable: z.boolean(),
  location: text,
  warranty: text,
  sold: z.boolean(),
  seller_claims: z.array(z.string().trim().max(200)).max(10),
});
type ModelItem = z.infer<typeof modelItemSchema>;
const modelResultSchema = z.strictObject({ is_listing: z.boolean(), items: z.array(modelItemSchema).max(80) });
const batchResultSchema = z.strictObject({ results: z.array(modelResultSchema.extend({ id: z.number().int() })) });

// Gemini refuses a schema with length limits on nested lists ("too many states for serving"), so those
// are left out of what we send. Its answer is still checked against them here.
const withoutListLimits = { override: ({ jsonSchema }: { jsonSchema: { maxItems?: number } }) => void delete jsonSchema.maxItems };
export const modelJsonSchema = z.toJSONSchema(modelResultSchema, withoutListLimits);
export const batchJsonSchema = z.toJSONSchema(batchResultSchema, withoutListLimits);

const SPECS: Record<Category, (keyof ModelItem)[]> = {
  LAPTOP: ["cpu", "ram_gb", "storage_gb", "gpu", "screen_in"],
  PHONE: ["ram_gb", "storage_gb", "camera_mp", "battery_mah"],
  TV: ["screen_in", "resolution", "smart"],
};

export type ExtractOutcome =
  | { status: "EXTRACTED"; items: ExtractedItem[] }
  | { status: "SKIPPED" }
  | { status: "FAILED"; error: string };

class InvalidOutputError extends Error {}

/** One retry with the reasons for the rejection, then FAILED. Quota and network errors are thrown to the caller. */
export async function extractPost(llm: Llm, redactedText: string, categories: Category[], temperature = 0): Promise<ExtractOutcome> {
  const request = { system: extractSystemPrompt(categories), schema: modelJsonSchema, temperature };
  let user = extractUserPrompt(redactedText);
  let problems = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const answer = await llm.generateJson({ ...request, user });
    try {
      const items = readAnswer(answer, redactedText, categories);
      return items.length > 0 ? { status: "EXTRACTED", items } : { status: "SKIPPED" };
    } catch (err) {
      if (!(err instanceof InvalidOutputError)) throw err;
      problems = err.message;
      user = correctionPrompt(redactedText, problems);
    }
  }
  return { status: "FAILED", error: problems.slice(0, 1000) };
}

/**
 * Asks about several posts in one request. Returns only the results that can be trusted: a post that is missing,
 * answered twice or rejected is left out, and the caller asks about it alone with extractPost().
 * Quota and network errors are thrown to the caller.
 */
export async function extractBatch(
  llm: Llm,
  posts: { id: number; text: string }[],
  categories: Category[],
  log: (message: string) => void = console.log,
): Promise<Map<number, ExtractOutcome>> {
  const answer = await llm.generateJson({ system: batchSystemPrompt(categories), user: batchUserPrompt(posts), schema: batchJsonSchema });
  let results: unknown;
  try {
    results = JSON.parse(answer).results;
  } catch {
    results = null;
  }
  if (!Array.isArray(results)) {
    log(`extract: unreadable answer for ${posts.length} posts, asking one by one`);
    return new Map();
  }

  const accepted = new Map<number, ExtractOutcome>();
  const unknown = results.filter((r) => !posts.some((p) => p.id === r?.id)).length;
  if (unknown > 0) log(`extract: ignored ${unknown} results with an unknown id`);
  for (const post of posts) {
    const own = results.filter((r) => r?.id === post.id);
    const { data } = batchResultSchema.shape.results.element.safeParse(own[0]);
    if (own.length !== 1 || !data) continue;
    // A spec that is not in the post's own text may come from its neighbour, so here it is a reason to ask again.
    if (data.is_listing && data.items.some((item) => categories.includes(item.category) && hasUnstatedSpec(item, post.text))) continue;
    // Seen with "MacBook Pro M5Pro": in a batch the chip can get lost, and with it which machine this is.
    if (data.is_listing && data.items.some((item) => item.category === "LAPTOP" && !item.cpu) && namesCpu(post.text)) continue;
    try {
      const items = checkResult(data, post.text, categories);
      accepted.set(post.id, items.length > 0 ? { status: "EXTRACTED", items } : { status: "SKIPPED" });
    } catch (err) {
      if (!(err instanceof InvalidOutputError)) throw err;
    }
  }
  return accepted;
}

function readAnswer(answer: string, source: string, categories: Category[]): ExtractedItem[] {
  let json: unknown;
  try {
    json = JSON.parse(answer);
  } catch {
    throw new InvalidOutputError("not valid JSON");
  }
  const parsed = modelResultSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvalidOutputError(parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n"));
  }
  return checkResult(parsed.data, source, categories);
}

/** Checks one result against the text of its own post. */
function checkResult(result: z.infer<typeof modelResultSchema>, source: string, categories: Category[]): ExtractedItem[] {
  if (!result.is_listing) return [];
  const wanted = result.items.filter((item) => categories.includes(item.category));
  const problems = wanted.flatMap((item, i) => findProblems(item, source).map((p) => `items.${i}.${p}`));
  if (problems.length > 0) throw new InvalidOutputError(problems.join("\n"));
  // Without a brand or a model there is no product to show or match.
  return wanted.filter((item) => item.brand || item.model).map((item) => toExtractedItem(item, source));
}

function findProblems(item: ModelItem, source: string): string[] {
  const problems: string[] = [];
  const price = item.price_etb;
  if (price !== null) {
    if (!priceIsInText(price, source)) problems.push(`price_etb: ${price} is not in the advert`);
    const range = PLAUSIBLE.priceEtb[item.category];
    if (price < range.min || price > range.max) problems.push(`price_etb: ${price} is not a believable price in birr`);
  }
  if (item.ram_gb !== null && item.category !== "TV") {
    const range = PLAUSIBLE.ramGb[item.category];
    if (item.ram_gb < range.min || item.ram_gb > range.max) problems.push(`ram_gb: ${item.ram_gb} is not believable`);
  }
  // "Battery 90%" is its health, not its size.
  if (item.battery_mah !== null && item.battery_mah < 500) problems.push(`battery_mah: ${item.battery_mah} is not a size in mAh`);
  if (item.model && !digitsAreInText(item.model, source)) problems.push(`model: "${item.model}" has numbers the advert does not have`);
  return problems;
}

/** "Excellent condition" says neither new nor used, so the model's guess is not kept. */
function statedCondition(condition: ModelItem["condition"], source: string): ModelItem["condition"] {
  if (condition === "NEW" && !saysNew(source)) return "UNKNOWN";
  if (condition === "USED" && !saysUsed(source)) return "UNKNOWN";
  return condition;
}

/** The item with every spec the advert doesn't state set to unknown. */
function onlyStatedSpecs(item: ModelItem, source: string): ModelItem {
  return {
    ...item,
    ram_gb: item.ram_gb !== null && sizeIsInText(item.ram_gb, source) ? item.ram_gb : null,
    storage_gb: item.storage_gb !== null && sizeIsInText(item.storage_gb, source) ? item.storage_gb : null,
    cpu: item.cpu && digitsAreInText(item.cpu, source) ? item.cpu : null,
    gpu: item.gpu && digitsAreInText(item.gpu, source) ? item.gpu : null,
    screen_in: item.screen_in !== null && sizeIsInText(item.screen_in, source) ? item.screen_in : null,
    camera_mp: item.camera_mp !== null && sizeIsInText(item.camera_mp, source) ? item.camera_mp : null,
    battery_mah: item.battery_mah !== null && sizeIsInText(item.battery_mah, source) ? item.battery_mah : null,
  };
}

/** "Redmi 9A" listed under "Brand: Xiaomi, Model: 9A" comes back as "9A", which is not its name. */
function withStatedSeries(model: string, source: string): string {
  const name = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*");
  const series = new RegExp(`\\b(redmi|poco)\\s+${name}(?![\\p{L}\\d])`, "iu").exec(source)?.[1];
  return series ? `${series} ${model}` : model;
}

function hasUnstatedSpec(item: ModelItem, source: string): boolean {
  const stated = onlyStatedSpecs(item, source);
  return SPECS[item.category].some((k) => stated[k] !== item[k] && item[k] !== "");
}

function toExtractedItem(item: ModelItem, source: string): ExtractedItem {
  // The listing is still good when a spec is not in the advert; only that spec is dropped.
  const checked = onlyStatedSpecs(item, source);
  const claims = item.seller_claims.map(redact).filter((c) => c !== "");
  return extractedItemSchema.parse({
    category: item.category,
    brand: item.brand || null,
    model: item.category === "PHONE" && item.model ? withStatedSeries(item.model, source) : item.model || null,
    specs: Object.fromEntries(SPECS[item.category].map((k) => [k, checked[k]]).filter(([, v]) => v !== null && v !== "")),
    condition: statedCondition(item.condition, source),
    priceEtb: item.price_etb,
    priceNegotiable: item.price_negotiable,
    location: item.location && wordsAreInText(item.location, source) ? redact(item.location) : null,
    warranty: item.warranty ? redact(item.warranty) : null,
    sold: item.sold,
    sellerClaims: claims.length > 0 ? claims : null,
  });
}
