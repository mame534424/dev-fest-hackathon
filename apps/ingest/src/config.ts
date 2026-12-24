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
  MAX_PAGES: z.coerce.number().int().min(1).default(5),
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
