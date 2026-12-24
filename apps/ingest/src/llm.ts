import { ApiError, GoogleGenAI } from "@google/genai";

// Gemini for ingestion only, with its own keys, so a scrape can't use up the chat quota.

/** What the rest of ingestion needs from a model. Tests pass a fake. */
export interface Llm {
  readonly embedModel: string;
  generateJson(request: { system: string; user: string; schema: unknown }): Promise<string>;
  embed(texts: string[]): Promise<number[][]>;
}

/** Every key is over its limit. The work stays pending. */
export class QuotaExhaustedError extends Error {
  override name = "QuotaExhaustedError";
}
/** Timeout, network or server trouble. Worth trying again. */
export class TransientLlmError extends Error {
  override name = "TransientLlmError";
}
/** No key is usable, or the request itself is wrong (for example an unknown model). Trying again won't help. */
export class LlmSetupError extends Error {
  override name = "LlmSetupError";
}

/** Hands out keys in turn and rests a key that hit its limit. Never exposes a key in a message. */
export class KeyPool {
  readonly #keys: { value: string; label: string; restUntil: number; rejected: boolean }[];
  readonly #cooldownMs: number;
  readonly #now: () => number;
  #next = 0;

  constructor(keys: string[], cooldownMs: number, now: () => number = Date.now) {
    if (keys.length === 0) throw new LlmSetupError("GEMINI_INGEST_KEYS is empty");
    this.#keys = keys.map((value, i) => ({ value, label: `key ${i + 1} of ${keys.length}`, restUntil: 0, rejected: false }));
    this.#cooldownMs = cooldownMs;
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
          key.restUntil = this.#now() + this.#cooldownMs;
          log(`gemini: ${key.label} hit its limit, resting it`);
        } else if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test((err as Error).message))) {
          key.rejected = true;
          log(`gemini: ${key.label} was rejected, check it in .env`);
        } else if (status !== undefined && status >= 400 && status < 500 && status !== 408) {
          throw new LlmSetupError(`Gemini refused the request (HTTP ${status}): ${(err as Error).message.slice(0, 300)}`);
        } else {
          throw new TransientLlmError(status ? `Gemini HTTP ${status}` : `Gemini call failed: ${(err as Error).name}`);
        }
      }
    }
    if (this.#keys.every((k) => k.rejected)) throw new LlmSetupError("Gemini rejected every key in GEMINI_INGEST_KEYS");
    throw new QuotaExhaustedError("every Gemini ingest key is over its limit");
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
}

export class GeminiLlm implements Llm {
  readonly embedModel: string;
  readonly #options: GeminiOptions;
  readonly #pool: KeyPool;
  readonly #clients = new Map<string, GoogleGenAI>();

  constructor(options: GeminiOptions) {
    this.#options = options;
    this.embedModel = options.embedModel;
    this.#pool = new KeyPool(options.keys, options.cooldownMs);
  }

  #client(key: string): GoogleGenAI {
    let client = this.#clients.get(key);
    if (!client) {
      client = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 60_000 } });
      this.#clients.set(key, client);
    }
    return client;
  }

  async generateJson({ system, user, schema }: { system: string; user: string; schema: unknown }): Promise<string> {
    const response = await this.#pool.run((key) =>
      this.#client(key).models.generateContent({
        model: this.#options.extractModel,
        contents: user,
        config: { systemInstruction: system, temperature: 0, responseMimeType: "application/json", responseJsonSchema: schema },
      }),
    );
    return response.text ?? "";
  }

  async embed(texts: string[]): Promise<number[][]> {
    const response = await this.#pool.run((key) =>
      this.#client(key).models.embedContent({
        model: this.#options.embedModel,
        // One Content per text: plain strings can be merged into a single vector by gemini-embedding-2.
        contents: texts.map((text) => ({ parts: [{ text }] })),
        config: { outputDimensionality: this.#options.embeddingDim },
      }),
    );
    const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
    if (vectors.length !== texts.length || vectors.some((v) => v.length !== this.#options.embeddingDim)) {
      throw new TransientLlmError(`Gemini returned ${vectors.length} usable embeddings for ${texts.length} texts`);
    }
    return vectors;
  }
}
