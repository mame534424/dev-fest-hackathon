import { ApiError, GoogleGenAI } from "@google/genai";
import { type EmbedRole, frameText, taskTypeFor } from "./framing.ts";
import { describeError } from "./retry.ts";

// Gemini for ingestion only, with its own keys, so a scrape can't use up the chat quota.

/** What the rest of ingestion needs from a model. Tests pass a fake. */
export interface Llm {
  readonly embedModel: string;
  generateJson(request: { system: string; user: string; schema: unknown; temperature?: number }): Promise<string>;
  /** Framed for the model by role, so callers pass plain text. */
  embed(texts: string[], role: EmbedRole): Promise<number[][]>;
}

/** Every key is over its limit. The work stays pending. */
export class QuotaExhaustedError extends Error {
  override name = "QuotaExhaustedError";
  /** When the first key can be used again, if known. */
  readonly retryAfterMs: number | null;
  /** True for a daily limit: waiting inside this run won't help. */
  readonly daily: boolean;
  constructor(message: string, { retryAfterMs = null, daily = false }: { retryAfterMs?: number | null; daily?: boolean } = {}) {
    super(message);
    this.retryAfterMs = retryAfterMs;
    this.daily = daily;
  }
}
/** Timeout, network or server trouble. Worth trying again. */
export class TransientLlmError extends Error {
  override name = "TransientLlmError";
}
/** No key is usable, or the request itself is wrong (for example an unknown model). Trying again won't help. */
export class LlmSetupError extends Error {
  override name = "LlmSetupError";
}
/** HTTP 400: Gemini refused what we sent. Either our request is wrong, or this one text is. */
export class BadRequestError extends LlmSetupError {
  override name = "BadRequestError";
}

/** Reads a 429 body: how long Gemini asks us to wait, and whether it is the daily limit. */
export function readQuotaError(message: string): { retryAfterMs: number | null; daily: boolean } {
  const delay = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(message)?.[1];
  // Google sends a short retryDelay with daily limits too, so the quota's name decides.
  return { retryAfterMs: delay ? Math.ceil(Number(delay) * 1000) : null, daily: /"quotaId"\s*:\s*"[^"]*PerDay/i.test(message) };
}

/** Hands out keys in turn and rests a key that hit its limit. Never exposes a key in a message. */
export class KeyPool {
  readonly #keys: { value: string; label: string; restUntil: number; daily: boolean; rejected: boolean }[];
  readonly #cooldownMs: number;
  readonly #dailyRestMs: number;
  readonly #now: () => number;
  #next = 0;

  constructor(keys: string[], cooldownMs: number, now: () => number = Date.now, dailyRestMs = 3_600_000) {
    if (keys.length === 0) throw new LlmSetupError("GEMINI_INGEST_KEYS is empty");
    this.#keys = keys.map((value, i) => ({ value, label: `key ${i + 1} of ${keys.length}`, restUntil: 0, daily: false, rejected: false }));
    this.#cooldownMs = cooldownMs;
    this.#dailyRestMs = dailyRestMs;
    this.#now = now;
  }

  async run<T>(call: (key: string) => Promise<T>, log: (message: string) => void = console.warn): Promise<T> {
    for (let tried = 0; tried < this.#keys.length; tried += 1) {
      const key = this.#take();
      if (!key) break;
      try {
        return await call(key.value);
      } catch (err) {
        const status = err instanceof ApiError ? err.status : undefined;
        if (status === 429) {
          const { retryAfterMs, daily } = readQuotaError((err as Error).message);
          key.daily = daily;
          key.restUntil = this.#now() + (daily ? this.#dailyRestMs : (retryAfterMs ?? this.#cooldownMs));
          log(`gemini: ${key.label} hit its ${daily ? "daily" : "per-minute"} limit, resting it`);
        } else if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test((err as Error).message))) {
          key.rejected = true;
          log(`gemini: ${key.label} was rejected, check it in .env`);
        } else if (status !== undefined && status >= 400 && status < 500 && status !== 408) {
          const Refused = status === 400 ? BadRequestError : LlmSetupError;
          throw new Refused(`Gemini refused the request (HTTP ${status}): ${(err as Error).message.slice(0, 600)}`);
        } else {
          throw new TransientLlmError(status ? `Gemini HTTP ${status}` : `Gemini call failed: ${describeError(err)}`);
        }
      }
    }
    const usable = this.#keys.filter((k) => !k.rejected);
    if (usable.length === 0) throw new LlmSetupError("Gemini rejected every key in GEMINI_INGEST_KEYS");
    const daily = usable.every((k) => k.daily);
    throw new QuotaExhaustedError(`every Gemini ingest key is over its ${daily ? "daily" : "per-minute"} limit`, {
      daily,
      retryAfterMs: Math.max(0, Math.min(...usable.map((k) => k.restUntil)) - this.#now()),
    });
  }

  #take() {
    for (let i = 0; i < this.#keys.length; i += 1) {
      const key = this.#keys[(this.#next + i) % this.#keys.length]!;
      if (!key.rejected && key.restUntil <= this.#now()) {
        this.#next = (this.#next + i + 1) % this.#keys.length;
        return key;
      }
    }
    return null;
  }
}

export interface GeminiOptions {
  keys: string[];
  extractModel: string;
  embedModel: string;
  embeddingDim: number;
  cooldownMs: number;
  dailyRestMs?: number;
}

export class GeminiLlm implements Llm {
  readonly embedModel: string;
  /** Tokens used by generateJson() so far. */
  readonly tokens = { input: 0, output: 0 };
  readonly #options: GeminiOptions;
  // Gemini counts its limits per model, so a used-up extraction quota must not stop the embeddings.
  readonly #extractPool: KeyPool;
  readonly #embedPool: KeyPool;
  readonly #clients = new Map<string, GoogleGenAI>();

  constructor(options: GeminiOptions) {
    this.#options = options;
    this.embedModel = options.embedModel;
    this.#extractPool = new KeyPool(options.keys, options.cooldownMs, Date.now, options.dailyRestMs);
    this.#embedPool = new KeyPool(options.keys, options.cooldownMs, Date.now, options.dailyRestMs);
  }

  #client(key: string): GoogleGenAI {
    let client = this.#clients.get(key);
    if (!client) {
      client = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 60_000 } });
      this.#clients.set(key, client);
    }
    return client;
  }

  async generateJson({ system, user, schema, temperature = 0 }: Parameters<Llm["generateJson"]>[0]): Promise<string> {
    const response = await this.#extractPool.run((key) =>
      this.#client(key).models.generateContent({
        model: this.#options.extractModel,
        contents: user,
        config: { systemInstruction: system, temperature, responseMimeType: "application/json", responseJsonSchema: schema },
      }),
    );
    this.tokens.input += response.usageMetadata?.promptTokenCount ?? 0;
    this.tokens.output += (response.usageMetadata?.candidatesTokenCount ?? 0) + (response.usageMetadata?.thoughtsTokenCount ?? 0);
    return response.text ?? "";
  }

  async embed(texts: string[], role: EmbedRole): Promise<number[][]> {
    const model = this.#options.embedModel;
    const taskType = taskTypeFor(model, role);
    const response = await this.#embedPool.run((key) =>
      this.#client(key).models.embedContent({
        model,
        // One Content per text: plain strings can be merged into a single vector by gemini-embedding-2.
        contents: texts.map((text) => ({ parts: [{ text: frameText(model, role, text) }] })),
        config: { outputDimensionality: this.#options.embeddingDim, ...(taskType && { taskType }) },
      }),
    );
    const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
    if (vectors.length !== texts.length || vectors.some((v) => v.length !== this.#options.embeddingDim)) {
      throw new TransientLlmError(`Gemini returned ${vectors.length} usable embeddings for ${texts.length} texts`);
    }
    return vectors;
  }
}
