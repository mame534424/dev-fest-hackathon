import {
  type Content,
  type FunctionCallingConfig,
  FunctionCallingConfigMode,
  GoogleGenAI,
  type GenerateContentResponse,
  type Part,
} from "@google/genai";
import { classifyError } from "./classifyError.ts";
import { frameText, normalize, taskTypeFor } from "./embedding.ts";
import {
  LLMInvalidOutputError,
  LLMRequestError,
  LLMTransientError,
} from "./errors.ts";
import { toGeminiJsonSchema } from "./jsonSchema.ts";
import type { KeyLease, KeyPool } from "./keyPool.ts";
import type {
  ChatInput,
  ChatMessage,
  ChatOutput,
  EmbedOptions,
  LLMProvider,
  Logger,
  StructuredInput,
  ToolCall,
  ToolChoice,
} from "./types.ts";

/** The part of the SDK we use. Tests pass a fake with the same shape. */
export type GeminiApi = Pick<GoogleGenAI["models"], "generateContent" | "embedContent" | "list">;

export interface GeminiModels {
  chat?: string | undefined;
  extract?: string | undefined;
  embed?: string | undefined;
}

export interface GeminiProviderOptions {
  pool: KeyPool;
  models: GeminiModels;
  /** Must match the `listings.embedding` column (vector(768)). */
  embeddingDim: number;
  requestTimeoutMs: number;
  /** Pause before retrying a timeout or overload. Default 500 ms. */
  retryDelayMs?: number;
  /** Name used in log lines, e.g. "chat" or "ingest". */
  label?: string;
  logger?: Logger;
  /** Builds the SDK client for one key. Tests replace it. */
  clientFactory?: (apiKey: string, timeoutMs: number) => GeminiApi;
  sleep?: (ms: number) => Promise<void>;
}

const EMBED_BATCH_SIZE = 50;
// Safety net: more attempts than this in one call means something is wrong with the loop.
const MAX_ATTEMPTS_PER_CALL_EXTRA = 3;

export class GeminiProvider implements LLMProvider {
  private readonly pool: KeyPool;
  private readonly models: GeminiModels;
  private readonly embeddingDim: number;
  private readonly requestTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly label: string;
  private readonly logger: Logger;
  private readonly clientFactory: (apiKey: string, timeoutMs: number) => GeminiApi;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly clients = new Map<string, GeminiApi>();

  constructor(options: GeminiProviderOptions) {
    this.pool = options.pool;
    this.models = options.models;
    this.embeddingDim = options.embeddingDim;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.label = options.label ?? "llm";
    this.logger = options.logger ?? console;
    this.clientFactory = options.clientFactory ?? defaultClientFactory;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  // --- Structured output (extraction) ---------------------------------------------------------

  async generateStructured<T>(input: StructuredInput<T>): Promise<T> {
    const model = this.modelFor("extract", input.model);
    const response = await this.withKey("generateStructured", (api) =>
      api.models.generateContent({
        model,
        contents: input.prompt,
        config: {
          ...(input.system ? { systemInstruction: input.system } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          responseMimeType: "application/json",
          responseJsonSchema: toGeminiJsonSchema(input.schema),
          httpOptions: { timeout: this.requestTimeoutMs },
        },
      }),
    );

    const text = this.readText(response);
    if (!text) throw new LLMInvalidOutputError(`The model returned no text${describeStop(response)}.`);

    let json: unknown;
    try {
      json = JSON.parse(stripCodeFence(text));
    } catch {
      throw new LLMInvalidOutputError("The model's reply was not valid JSON.", ["The reply must be a single JSON value."]);
    }

    const parsed = input.schema.safeParse(json);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
      throw new LLMInvalidOutputError(`The model's JSON did not match the schema (${issues.length} problem(s)).`, issues);
    }
    return parsed.data;
  }

  // --- Chat with function calling -------------------------------------------------------------

  async chatWithTools(input: ChatInput): Promise<ChatOutput> {
    const model = this.modelFor("chat", input.model);
    if (input.messages.length === 0) throw new LLMRequestError("chatWithTools needs at least one message.");
    const contents = toContents(input.messages);
    const tools = input.tools ?? [];

    const response = await this.withKey("chatWithTools", (api) =>
      api.models.generateContent({
        model,
        contents,
        config: {
          ...(input.system ? { systemInstruction: input.system } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(tools.length > 0
            ? {
                tools: [
                  {
                    functionDeclarations: tools.map((tool) => ({
                      name: tool.name,
                      description: tool.description,
                      parametersJsonSchema: toGeminiJsonSchema(tool.parameters),
                    })),
                  },
                ],
              }
            : {}),
          ...(tools.length > 0 && input.toolChoice && input.toolChoice !== "auto"
            ? { toolConfig: { functionCallingConfig: toFunctionCallingConfig(input.toolChoice, tools.map((t) => t.name)) } }
            : {}),
          httpOptions: { timeout: this.requestTimeoutMs },
        },
      }),
    );

    const candidate = response.candidates?.[0];
    const finishReason = candidate?.finishReason;
    let text = "";
    const toolCalls: ToolCall[] = [];
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thought) continue; // the model's private reasoning summary
      if (part.text) text += part.text;
      if (part.functionCall?.name) {
        const call: ToolCall = { name: part.functionCall.name, args: part.functionCall.args ?? {} };
        if (part.functionCall.id) call.id = part.functionCall.id;
        if (part.thoughtSignature) call.signature = part.thoughtSignature;
        toolCalls.push(call);
      }
    }

    if (!text.trim() && toolCalls.length === 0) {
      throw new LLMInvalidOutputError(`The model returned neither text nor a tool call${describeStop(response)}.`);
    }
    return { text, toolCalls, ...(finishReason ? { finishReason: String(finishReason) } : {}) };
  }

  // --- Embeddings -----------------------------------------------------------------------------

  async embed(texts: string[], options: EmbedOptions): Promise<number[][]> {
    if (texts.length === 0) return [];
    const model = this.modelFor("embed");
    if (texts.some((text) => text.trim() === "")) {
      throw new LLMRequestError("embed() was given an empty text.");
    }

    const taskType = taskTypeFor(model, options.role);
    const vectors: number[][] = [];

    for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
      const batch = texts.slice(start, start + EMBED_BATCH_SIZE);
      const framed = batch.map((text) => frameText(model, options.role, text));
      // One Content per text, so gemini-embedding-2 returns one vector each instead of one merged vector.
      const contents: Content[] = framed.map((text) => ({ parts: [{ text }] }));

      const response = await this.withKey("embed", (api) =>
        api.models.embedContent({
          model,
          contents,
          config: {
            outputDimensionality: this.embeddingDim,
            ...(taskType ? { taskType } : {}),
            httpOptions: { timeout: this.requestTimeoutMs },
          },
        }),
      );

      const embeddings = response.embeddings ?? [];
      if (embeddings.length !== batch.length) {
        throw new LLMInvalidOutputError(`Asked for ${batch.length} embeddings, got ${embeddings.length}.`);
      }
      for (const embedding of embeddings) {
        const values = embedding.values ?? [];
        if (values.length !== this.embeddingDim) {
          throw new LLMInvalidOutputError(
            `Expected ${this.embeddingDim}-number embeddings, got ${values.length}. Check GEMINI_EMBED_MODEL and EMBEDDING_DIM.`,
          );
        }
        const unit = normalize(values);
        if (!unit) throw new LLMInvalidOutputError("The model returned an all-zero embedding.");
        vectors.push(unit);
      }
    }
    return vectors;
  }

  // --- Setup help -----------------------------------------------------------------------------

  /** Models this key can call, with what each can do. Used by `npm run llm:models`. */
  async listModels(): Promise<{ name: string; actions: string[] }[]> {
    return this.withKey("listModels", async (api) => {
      const out: { name: string; actions: string[] }[] = [];
      const pager = await api.models.list({ config: { pageSize: 100 } });
      for await (const model of pager) {
        out.push({ name: (model.name ?? "").replace(/^models\//, ""), actions: model.supportedActions ?? [] });
      }
      return out;
    });
  }

  // --- Key rotation and retries ---------------------------------------------------------------

  /**
   * Runs `run` with the next key. A key that is out of quota is rested and the call moves on to the
   * next key; a rejected key is dropped; a timeout or overload is retried once. Anything else
   * (wrong model name, a bug of ours) is raised straight away.
   */
  private async withKey<T>(operation: string, run: (api: { models: GeminiApi }) => Promise<T>): Promise<T> {
    let transientRetries = 0;
    const maxAttempts = this.pool.size + MAX_ATTEMPTS_PER_CALL_EXTRA;

    for (let attempt = 1; ; attempt++) {
      const lease = this.pool.acquire(); // throws QuotaExhaustedError / KeysRejectedError when none is usable
      try {
        const result = await run({ models: this.clientFor(lease) });
        this.pool.reportSuccess(lease);
        return result;
      } catch (err) {
        const failure = classifyError(err);
        const reason = this.pool.redact(failure.message);

        if (failure.kind === "quota") {
          this.pool.reportQuota(lease, failure.retryAfterMs);
          this.logger.warn(`[${this.label}] ${operation}: key ${lease.index + 1}/${this.pool.size} is out of quota; ${this.nextStep()}.`);
        } else if (failure.kind === "key_rejected") {
          this.pool.reportRejected(lease);
          this.logger.warn(`[${this.label}] ${operation}: key ${lease.index + 1}/${this.pool.size} was rejected by Google; ${this.nextStep()}.`);
        } else if (failure.kind === "transient") {
          if (transientRetries >= 1) throw new LLMTransientError(`Gemini ${operation} failed twice: ${reason}`);
          transientRetries++;
          this.logger.warn(`[${this.label}] ${operation}: temporary failure (${reason}); retrying once.`);
          await this.sleep(this.retryDelayMs);
        } else if (failure.kind === "request") {
          throw new LLMRequestError(`Gemini ${operation} was refused: ${reason}`, failure.status);
        } else {
          throw err;
        }

        if (attempt >= maxAttempts) throw new LLMTransientError(`Gemini ${operation} gave up after ${attempt} attempts.`);
      }
    }
  }

  private nextStep(): string {
    return this.pool.status().available > 0 ? "trying the next key" : "no other key is available right now";
  }

  private clientFor(lease: KeyLease): GeminiApi {
    let client = this.clients.get(lease.key);
    if (!client) {
      client = this.clientFactory(lease.key, this.requestTimeoutMs);
      this.clients.set(lease.key, client);
    }
    return client;
  }

  private modelFor(kind: keyof GeminiModels, override?: string): string {
    const model = override ?? this.models[kind];
    if (!model) {
      const variable = { chat: "GEMINI_CHAT_MODEL", extract: "GEMINI_EXTRACT_MODEL", embed: "GEMINI_EMBED_MODEL" }[kind];
      throw new LLMRequestError(`${variable} is not set. Run \`npm run llm:models\` to see which models your key can use.`);
    }
    return model;
  }

  private readText(response: GenerateContentResponse): string {
    const parts = response.candidates?.[0]?.content?.parts ?? [];
    return parts
      .filter((part: Part) => !part.thought && typeof part.text === "string")
      .map((part: Part) => part.text)
      .join("")
      .trim();
  }
}

function defaultClientFactory(apiKey: string, timeoutMs: number): GeminiApi {
  // attempts: 1 turns off the SDK's own retries; retries and key rotation are ours.
  return new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } } }).models;
}

function toContents(messages: ChatMessage[]): Content[] {
  return messages.map((message): Content => {
    switch (message.role) {
      case "user": {
        if (message.text.trim() === "") throw new LLMRequestError("A user message is empty.");
        return { role: "user", parts: [{ text: message.text }] };
      }
      case "model": {
        const parts: Part[] = [];
        if (message.text) parts.push({ text: message.text });
        for (const call of message.toolCalls ?? []) {
          parts.push({
            functionCall: { name: call.name, args: call.args, ...(call.id ? { id: call.id } : {}) },
            ...(call.signature ? { thoughtSignature: call.signature } : {}),
          });
        }
        if (parts.length === 0) throw new LLMRequestError("A model message has neither text nor tool calls.");
        return { role: "model", parts };
      }
      case "tool": {
        if (message.results.length === 0) throw new LLMRequestError("A tool message has no results.");
        return {
          role: "user",
          parts: message.results.map((result) => ({
            functionResponse: {
              name: result.name,
              response: isPlainObject(result.result) ? result.result : { result: result.result },
              ...(result.id ? { id: result.id } : {}),
            },
          })),
        };
      }
    }
  });
}

function toFunctionCallingConfig(choice: Exclude<ToolChoice, "auto">, declared: string[]): FunctionCallingConfig {
  if (choice === "none") return { mode: FunctionCallingConfigMode.NONE };
  const unknown = choice.only.filter((name) => !declared.includes(name));
  if (choice.only.length === 0 || unknown.length > 0) {
    throw new LLMRequestError(`toolChoice names tools that are not declared: ${unknown.join(", ") || "(none given)"}`);
  }
  return { mode: FunctionCallingConfigMode.ANY, allowedFunctionNames: choice.only };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Some models wrap JSON in a ```json fence even when asked not to. */
function stripCodeFence(text: string): string {
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text.trim());
  return match?.[1] ?? text;
}

function describeStop(response: GenerateContentResponse): string {
  const blocked = response.promptFeedback?.blockReason;
  const finish = response.candidates?.[0]?.finishReason;
  if (blocked) return ` (prompt blocked: ${String(blocked)})`;
  if (finish) return ` (finish reason: ${String(finish)})`;
  return "";
}
