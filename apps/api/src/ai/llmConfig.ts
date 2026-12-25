import { z } from "zod";

// Gemini settings. Kept apart from config.ts so scripts such as `npm run llm:ping` can read just
// these (no database or bot token needed). config.ts includes the same fields.

/** "key1, key2,key3" -> ["key1","key2","key3"]. Trims, drops blanks and repeats. Never echoes a key in an error. */
const keyList = z
  .string()
  .default("")
  .transform((raw) => [...new Set(raw.split(",").map((k) => k.trim()).filter(Boolean))])
  .refine((keys) => keys.every((k) => k.length >= 20 && !/\s/.test(k)), {
    message: "every key must be at least 20 characters with no spaces (check for a stray comma or quote)",
  });

const modelId = z
  .string()
  .regex(/^(models\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/, "must be a model id such as the ones `npm run llm:models` prints")
  .optional();

export const llmShape = {
  // Comma-separated. Chat keys serve the live app; ingest keys serve scraping, so a big
  // scrape cannot use up the quota the chat needs. Use keys from DIFFERENT Google projects:
  // the free-tier quota is per project, so two keys from one project share one quota.
  GEMINI_CHAT_KEYS: keyList,
  GEMINI_INGEST_KEYS: keyList,
  GEMINI_CHAT_MODEL: modelId,
  GEMINI_EXTRACT_MODEL: modelId,
  GEMINI_EMBED_MODEL: modelId,
  // The listings.embedding column is vector(768); changing this needs a migration.
  EMBEDDING_DIM: z.coerce
    .number()
    .int()
    .default(768)
    .refine((n) => n === 768, "must be 768 (the listings.embedding column is vector(768))"),
  // First pause after a key runs out of quota. Doubles on each repeat, up to 30 minutes.
  GEMINI_KEY_COOLDOWN_MS: z.coerce.number().int().min(1000).default(60_000),
  GEMINI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).default(30_000),
};

export const llmSchema = z.object(llmShape);
export type LlmConfig = z.infer<typeof llmSchema>;

export class LlmConfigError extends Error {
  override name = "LlmConfigError";
}

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const result = llmSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join(".") || "(env)"}: ${i.message}`).join("\n");
    throw new LlmConfigError(`Invalid Gemini configuration:\n${problems}`);
  }
  return result.data;
}
