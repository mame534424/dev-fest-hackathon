import { z } from "zod";

// Every environment variable the ingestion code reads is declared here and checked once at startup.
// Add new variables here and to .env.example.
const envSchema = z.object({
  DATABASE_URL: z
    .string()
    .min(1, "is required")
    .refine((v) => /^postgres(ql)?:\/\//.test(v), "must be a postgres:// or postgresql:// URL"),
  // Secret salt for seller keys. Changing it changes every key, so set it once and keep it.
  SELLER_KEY_SALT: z.string().min(16, "must be at least 16 characters"),
  INGEST_DELAY_MS: z.coerce.number().int().min(0).default(4000),
  // Needed by extract and embed, not by collect; geminiOptions() checks them. Never the chat keys.
  GEMINI_INGEST_KEYS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((k) => k.trim()).filter(Boolean)),
  GEMINI_EXTRACT_MODEL: z.string().trim().default(""),
  GEMINI_EMBED_MODEL: z.string().trim().default(""),
  // The database column is vector(768).
  EMBEDDING_DIM: z.coerce.number().refine((v) => v === 768, "must be 768").default(768),
  GEMINI_KEY_COOLDOWN_MS: z.coerce.number().int().min(0).default(60_000),
});

export type IngestConfig = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Validates the given environment. Throws ConfigError listing every problem, never the values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): IngestConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(env)"}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`Invalid ingest configuration:\n${problems}`);
  }
  return result.data;
}

/** The Gemini settings, or a ConfigError naming the variables still to fill in. */
export function geminiOptions(config: IngestConfig) {
  const missing = [
    config.GEMINI_INGEST_KEYS.length === 0 && "GEMINI_INGEST_KEYS",
    config.GEMINI_EXTRACT_MODEL === "" && "GEMINI_EXTRACT_MODEL",
    config.GEMINI_EMBED_MODEL === "" && "GEMINI_EMBED_MODEL",
  ].filter((v) => v !== false);
  if (missing.length > 0) throw new ConfigError(`Set these in apps/ingest/.env: ${missing.join(", ")}`);
  return {
    keys: config.GEMINI_INGEST_KEYS,
    extractModel: config.GEMINI_EXTRACT_MODEL,
    embedModel: config.GEMINI_EMBED_MODEL,
    embeddingDim: config.EMBEDDING_DIM,
    cooldownMs: config.GEMINI_KEY_COOLDOWN_MS,
  };
}
