import { GeminiProvider } from "./geminiProvider.ts";
import { KeyPool } from "./keyPool.ts";
import type { LlmConfig } from "./llmConfig.ts";
import type { Logger } from "./types.ts";

export * from "./errors.ts";
export { GeminiProvider } from "./geminiProvider.ts";
export { KeyPool } from "./keyPool.ts";
export { loadLlmConfig, type LlmConfig } from "./llmConfig.ts";
export type * from "./types.ts";

export type LlmRole = "chat" | "ingest";

/**
 * One provider per role, each with its own keys. A role with no keys gets no provider, so the app
 * can run without Gemini until a feature needs it. Chat never falls back to ingest keys or the
 * other way round: a scrape must not use up the chat quota.
 */
export function createGeminiProvider(
  config: Pick<
    LlmConfig,
    | "GEMINI_CHAT_KEYS"
    | "GEMINI_INGEST_KEYS"
    | "GEMINI_CHAT_MODEL"
    | "GEMINI_EXTRACT_MODEL"
    | "GEMINI_EMBED_MODEL"
    | "EMBEDDING_DIM"
    | "GEMINI_KEY_COOLDOWN_MS"
    | "GEMINI_REQUEST_TIMEOUT_MS"
  >,
  role: LlmRole,
  options: { logger?: Logger; keysOverride?: string[] } = {},
): GeminiProvider | undefined {
  const keys = options.keysOverride ?? (role === "chat" ? config.GEMINI_CHAT_KEYS : config.GEMINI_INGEST_KEYS);
  if (keys.length === 0) return undefined;

  const logger = options.logger ?? console;
  const pool = new KeyPool(keys, { cooldownMs: config.GEMINI_KEY_COOLDOWN_MS });

  return new GeminiProvider({
    pool,
    models: {
      chat: config.GEMINI_CHAT_MODEL,
      extract: config.GEMINI_EXTRACT_MODEL,
      embed: config.GEMINI_EMBED_MODEL,
    },
    embeddingDim: config.EMBEDDING_DIM,
    requestTimeoutMs: config.GEMINI_REQUEST_TIMEOUT_MS,
    label: role,
    logger,
  });
}
