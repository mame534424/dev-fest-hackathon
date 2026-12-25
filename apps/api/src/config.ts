import { z } from "zod";
import { llmShape } from "./ai/llmConfig.ts";

// Every environment variable the API reads is declared here and checked once at startup.
// Later tasks add their variables to this schema and to .env.example.
const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z
      .string()
      .min(1, "is required")
      .refine((v) => /^postgres(ql)?:\/\//.test(v), "must be a postgres:// or postgresql:// URL"),

    // --- Telegram login and bot (Task 2) ---
    // From @BotFather. Required unless DEV_AUTH_BYPASS=true.
    BOT_TOKEN: z
      .string()
      .regex(/^\d+:[\w-]{20,}$/, "must look like 123456:ABC-DEF... (from @BotFather)")
      .optional(),
    // Dev only: skip Telegram verification and act as a fixed test user. Refused in production.
    DEV_AUTH_BYPASS: z.stringbool().default(false),
    // initData older than this is rejected.
    INIT_DATA_MAX_AGE_SEC: z.coerce.number().int().min(60).default(86_400),
    // Comma-separated browser origins allowed to call the API (the Vercel URL in production).
    WEB_ORIGIN: z.string().min(1).optional(),
    // off: no bot. polling: local development. webhook: Render (the instance can sleep).
    BOT_MODE: z.enum(["off", "polling", "webhook"]).default("off"),
    // HTTPS URL of the deployed web app, opened by the bot's buttons.
    MINI_APP_URL: z.url().optional(),
    // Public HTTPS URL of this API, used by `npm run bot:webhook`.
    API_PUBLIC_URL: z.url().optional(),
    // Random string Telegram sends back on every webhook call, so we can reject forged calls.
    TELEGRAM_WEBHOOK_SECRET: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,256}$/, "must be 16-256 characters: letters, digits, _ or -")
      .optional(),

    // --- Gemini (Task 3): keys, models, embedding size. Optional until a feature needs them. ---
    ...llmShape,
    // --- Scheduled ingestion (Task 14.1). Without INGEST_SECRET the /internal/ingest routes do not exist. ---
    // Sent by the scheduler in the X-Ingest-Secret header.
    INGEST_SECRET: z
      .string()
      .regex(/^[A-Za-z0-9_-]{32,256}$/, "must be 32-256 characters: letters, digits, _ or -")
      .optional(),
    // A run still going after this many minutes is stopped; the next run continues where it stopped.
    INGEST_TIMEOUT_MIN: z.coerce.number().int().min(1).max(180).default(45),
  })
  .superRefine((env, ctx) => {
    const fail = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });

    if (env.DEV_AUTH_BYPASS && env.NODE_ENV === "production") {
      fail("DEV_AUTH_BYPASS", "must not be true when NODE_ENV=production");
    }
    if (!env.DEV_AUTH_BYPASS && !env.BOT_TOKEN) {
      fail("BOT_TOKEN", "is required (or set DEV_AUTH_BYPASS=true for local development)");
    }
    if (env.NODE_ENV === "production" && !env.WEB_ORIGIN) {
      fail("WEB_ORIGIN", "is required in production (the web app's origin)");
    }
    if (env.BOT_MODE !== "off") {
      if (!env.BOT_TOKEN) fail("BOT_TOKEN", `is required when BOT_MODE=${env.BOT_MODE}`);
      if (!env.MINI_APP_URL?.startsWith("https://")) {
        fail("MINI_APP_URL", `must be an https:// URL when BOT_MODE=${env.BOT_MODE}`);
      }
    }
    if (env.BOT_MODE === "webhook" && !env.TELEGRAM_WEBHOOK_SECRET) {
      fail("TELEGRAM_WEBHOOK_SECRET", "is required when BOT_MODE=webhook");
    }
  })
  .transform((env) => ({
    ...env,
    WEB_ORIGINS: (env.WEB_ORIGIN ?? "http://localhost:3000")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  }));

export type Config = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Validates the given environment. Throws ConfigError listing every problem, never the values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(env)"}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}
