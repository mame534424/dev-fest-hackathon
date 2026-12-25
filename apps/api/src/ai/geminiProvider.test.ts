import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  embeddingResponse,
  fakeClock,
  fakeGemini,
  invalidKeyError,
  KEY_A,
  KEY_B,
  KEY_C,
  overloadedError,
  quotaError,
  recordingLogger,
  textResponse,
  toolCallResponse,
  vec,
  apiError,
} from "./fakeGemini.ts";
import { GeminiProvider, type GeminiModels } from "./geminiProvider.ts";
import {
  KeysRejectedError,
  LLMInvalidOutputError,
  LLMRequestError,
  LLMTransientError,
  QuotaExhaustedError,
} from "./errors.ts";
import { KeyPool } from "./keyPool.ts";

const MODELS: GeminiModels = { chat: "chat-model", extract: "extract-model", embed: "gemini-embedding-001" };
const DIM = 768;

function setup(
  script: Parameters<typeof fakeGemini>[0],
  options: { keys?: string[]; models?: GeminiModels; cooldownMs?: number } = {},
) {
  const fake = fakeGemini(script);
  const clock = fakeClock();
  const logger = recordingLogger();
  const keys = options.keys ?? Object.keys(script);
  const pool = new KeyPool(keys, { cooldownMs: options.cooldownMs ?? 60_000, now: clock.now });
  const provider = new GeminiProvider({
    pool,
    models: options.models ?? MODELS,
    embeddingDim: DIM,
    requestTimeoutMs: 5000,
    retryDelayMs: 0,
    logger,
    clientFactory: fake.clientFactory,
    sleep: async () => {},
  });
  return { provider, fake, clock, logger, pool };
}

const ask = (provider: GeminiProvider) => provider.chatWithTools({ messages: [{ role: "user", text: "hi" }] });

describe("key rotation", () => {
  it("uses the keys in turn, one per call", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("a")], [KEY_B]: [textResponse("b")], [KEY_C]: [textResponse("c")] });
    const replies = [];
    for (let i = 0; i < 4; i++) replies.push((await ask(provider)).text);
    expect(replies).toEqual(["a", "b", "c", "a"]);
    expect(fake.keysUsed()).toEqual([KEY_A, KEY_B, KEY_C, KEY_A]);
  });

  it("on a 429 it pauses that key, moves to the next one in the same call, and logs the switch", async () => {
    const { provider, fake, logger } = setup({ [KEY_A]: [quotaError("30s")], [KEY_B]: [textResponse("from b")] });
    expect((await ask(provider)).text).toBe("from b");
    expect(fake.keysUsed()).toEqual([KEY_A, KEY_B]);
    expect(logger.lines.join("\n")).toMatch(/key 1\/2 is out of quota; trying the next key/);

    // The paused key is skipped by the next calls.
    await ask(provider);
    await ask(provider);
    expect(fake.keysUsed().slice(2)).toEqual([KEY_B, KEY_B]);
  });

  it("drops an invalid key and keeps working with the valid one", async () => {
    const { provider, fake, logger } = setup({ [KEY_A]: [invalidKeyError()], [KEY_B]: [textResponse("ok")] });
    expect((await ask(provider)).text).toBe("ok");
    await ask(provider);
    await ask(provider);
    expect(fake.keysUsed()).toEqual([KEY_A, KEY_B, KEY_B, KEY_B]); // the invalid key is tried only once
    expect(logger.lines.join("\n")).toMatch(/key 1\/2 was rejected by Google/);
  });

  it("throws QuotaExhaustedError when every key is out of quota, then recovers after the cooldown", async () => {
    const { provider, fake, clock } = setup(
      { [KEY_A]: [quotaError(), textResponse("a again")], [KEY_B]: [quotaError(), textResponse("b again")] },
      { cooldownMs: 60_000 },
    );

    const err = await ask(provider).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExhaustedError);
    expect((err as QuotaExhaustedError).retryAfterMs).toBe(60_000);
    expect(fake.calls).toHaveLength(2);

    // While paused, no request is sent at all.
    await expect(ask(provider)).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect(fake.calls).toHaveLength(2);

    clock.advance(60_000);
    expect((await ask(provider)).text).toBe("a again");
  });

  it("throws KeysRejectedError when Google rejects every key", async () => {
    const { provider } = setup({ [KEY_A]: [invalidKeyError()], [KEY_B]: [invalidKeyError()] });
    await expect(ask(provider)).rejects.toBeInstanceOf(KeysRejectedError);
  });

  it("works with a single key", async () => {
    const { provider } = setup({ [KEY_A]: [textResponse("solo")] });
    expect((await ask(provider)).text).toBe("solo");
  });
});

describe("retries and error handling", () => {
  it("retries a timeout or overload once and succeeds", async () => {
    const { provider, fake, logger } = setup({ [KEY_A]: [overloadedError(), textResponse("fine")] }, { keys: [KEY_A] });
    expect((await ask(provider)).text).toBe("fine");
    expect(fake.calls).toHaveLength(2);
    expect(logger.lines.join("\n")).toMatch(/temporary failure/);
  });

  it("gives up after the second temporary failure", async () => {
    const { provider, fake } = setup({ [KEY_A]: [overloadedError()] }, { keys: [KEY_A] });
    await expect(ask(provider)).rejects.toBeInstanceOf(LLMTransientError);
    expect(fake.calls).toHaveLength(2);
  });

  it("does not pause a key because of a temporary failure", async () => {
    const { provider, pool } = setup({ [KEY_A]: [overloadedError(), textResponse("fine")] }, { keys: [KEY_A] });
    await ask(provider);
    expect(pool.status()).toMatchObject({ available: 1, paused: 0 });
  });

  it("raises a request error at once, without rotating or pausing keys", async () => {
    const { provider, fake, pool } = setup({
      [KEY_A]: [apiError(404, { status: "NOT_FOUND", message: "models/chat-model is not found" })],
      [KEY_B]: [textResponse("never reached")],
    });
    const err = await ask(provider).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LLMRequestError);
    expect((err as LLMRequestError).status).toBe(404);
    expect(fake.calls).toHaveLength(1);
    expect(pool.status()).toMatchObject({ available: 2 });
  });

  it("lets an unexpected error (a bug of ours) through unchanged", async () => {
    const bug = new TypeError("Cannot read properties of undefined");
    const { provider } = setup({ [KEY_A]: [bug] }, { keys: [KEY_A] });
    await expect(ask(provider)).rejects.toBe(bug);
  });

  it("never puts a key in an error message or a log line", async () => {
    const leaky = apiError(404, `models/x not found for key ${KEY_A}`);
    const { provider, logger } = setup({ [KEY_A]: [leaky] }, { keys: [KEY_A] });
    const err = (await ask(provider).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain(KEY_A);
    expect(err.message).toContain("[api-key]");
    expect(logger.lines.join("\n")).not.toContain(KEY_A);
  });

  it("names the missing setting when a model is not configured", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("x")] }, { keys: [KEY_A], models: {} });
    await expect(ask(provider)).rejects.toThrow(/GEMINI_CHAT_MODEL is not set/);
    await expect(provider.generateStructured({ prompt: "p", schema: z.object({}) })).rejects.toThrow(/GEMINI_EXTRACT_MODEL/);
    await expect(provider.embed(["a"], { role: "document" })).rejects.toThrow(/GEMINI_EMBED_MODEL/);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("generateStructured", () => {
  const schema = z.object({ city: z.string().nullable(), price: z.number().nullable() });

  it("asks for JSON in the schema's shape and returns the validated object", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse('{"city":"Addis Ababa","price":null}')] }, { keys: [KEY_A] });
    const result = await provider.generateStructured({ system: "Extract.", prompt: "Laptop in Addis", schema });
    expect(result).toEqual({ city: "Addis Ababa", price: null });

    const params = fake.calls[0]!.params as { model: string; contents: string; config: Record<string, unknown> };
    expect(params.model).toBe("extract-model");
    expect(params.contents).toBe("Laptop in Addis");
    expect(params.config["systemInstruction"]).toBe("Extract.");
    expect(params.config["responseMimeType"]).toBe("application/json");
    const jsonSchema = params.config["responseJsonSchema"] as Record<string, unknown>;
    expect(jsonSchema["$schema"]).toBeUndefined();
    expect(jsonSchema["type"]).toBe("object");
    expect(Object.keys(jsonSchema["properties"] as object)).toEqual(["city", "price"]);
  });

  it("accepts JSON wrapped in a code fence", async () => {
    const { provider } = setup({ [KEY_A]: [textResponse('```json\n{"city":null,"price":45000}\n```')] }, { keys: [KEY_A] });
    expect(await provider.generateStructured({ prompt: "p", schema })).toEqual({ city: null, price: 45000 });
  });

  it("lets a call override the model", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse('{"city":null,"price":null}')] }, { keys: [KEY_A] });
    await provider.generateStructured({ prompt: "p", schema, model: "other-model" });
    expect((fake.calls[0]!.params as { model: string }).model).toBe("other-model");
  });

  it("rejects text that is not JSON", async () => {
    const { provider } = setup({ [KEY_A]: [textResponse("Sure! Here is the answer.")] }, { keys: [KEY_A] });
    await expect(provider.generateStructured({ prompt: "p", schema })).rejects.toBeInstanceOf(LLMInvalidOutputError);
  });

  it("rejects JSON that does not match, and lists the problems so a retry can include them", async () => {
    const { provider } = setup({ [KEY_A]: [textResponse('{"city":5,"price":"85k"}')] }, { keys: [KEY_A] });
    const err = (await provider.generateStructured({ prompt: "p", schema }).catch((e: unknown) => e)) as LLMInvalidOutputError;
    expect(err).toBeInstanceOf(LLMInvalidOutputError);
    expect(err.issues.map((i) => i.split(":")[0])).toEqual(["city", "price"]);
  });

  it("rejects an empty or blocked reply", async () => {
    const blocked = { promptFeedback: { blockReason: "SAFETY" } } as never;
    const { provider } = setup({ [KEY_A]: [blocked] }, { keys: [KEY_A] });
    await expect(provider.generateStructured({ prompt: "p", schema })).rejects.toThrow(/blocked: SAFETY/);
  });

  it("ignores the model's reasoning parts when reading the answer", async () => {
    const reply = {
      candidates: [{ content: { parts: [{ text: "thinking about it", thought: true }, { text: '{"city":null,"price":1}' }] } }],
    } as never;
    const { provider } = setup({ [KEY_A]: [reply] }, { keys: [KEY_A] });
    expect(await provider.generateStructured({ prompt: "p", schema })).toEqual({ city: null, price: 1 });
  });
});

describe("chatWithTools", () => {
  const searchTool = {
    name: "search_listings",
    description: "Search listings",
    parameters: z.object({ category: z.enum(["laptop", "phone"]), budget_max: z.number().nullable() }),
  };

  it("returns plain text and sends the system prompt and history", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("What is your budget?")] }, { keys: [KEY_A] });
    const out = await provider.chatWithTools({
      system: "You help buyers.",
      messages: [
        { role: "user", text: "I want a laptop" },
        { role: "model", text: "For what use?" },
        { role: "user", text: "coding" },
      ],
    });
    expect(out).toEqual({ text: "What is your budget?", toolCalls: [], finishReason: "STOP" });

    const params = fake.calls[0]!.params as { model: string; contents: unknown; config: Record<string, unknown> };
    expect(params.model).toBe("chat-model");
    expect(params.config["systemInstruction"]).toBe("You help buyers.");
    expect(params.config["tools"]).toBeUndefined();
    expect(params.contents).toEqual([
      { role: "user", parts: [{ text: "I want a laptop" }] },
      { role: "model", parts: [{ text: "For what use?" }] },
      { role: "user", parts: [{ text: "coding" }] },
    ]);
  });

  it("declares tools from their Zod schemas", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("ok")] }, { keys: [KEY_A] });
    await provider.chatWithTools({ messages: [{ role: "user", text: "hi" }], tools: [searchTool] });

    const config = (fake.calls[0]!.params as { config: { tools: { functionDeclarations: Record<string, unknown>[] }[] } }).config;
    const declaration = config.tools[0]!.functionDeclarations[0]!;
    expect(declaration["name"]).toBe("search_listings");
    expect(declaration["description"]).toBe("Search listings");
    const schema = declaration["parametersJsonSchema"] as { properties: Record<string, { enum?: string[] }>; required: string[] };
    expect(schema.properties["category"]?.enum).toEqual(["laptop", "phone"]);
    expect(schema.required).toEqual(["category", "budget_max"]);
  });

  it("returns the tool calls the model asks for, with id and signature", async () => {
    const reply = toolCallResponse([{ name: "search_listings", args: { category: "laptop", budget_max: 90000 }, id: "c1", signature: "sig-1" }]);
    const { provider } = setup({ [KEY_A]: [reply] }, { keys: [KEY_A] });
    const out = await provider.chatWithTools({ messages: [{ role: "user", text: "laptop under 90k" }], tools: [searchTool] });
    expect(out.text).toBe("");
    expect(out.toolCalls).toEqual([{ name: "search_listings", args: { category: "laptop", budget_max: 90000 }, id: "c1", signature: "sig-1" }]);
  });

  it("sends a tool round-trip back in Gemini's format, keeping the signature", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("Here are 2 laptops.")] }, { keys: [KEY_A] });
    await provider.chatWithTools({
      tools: [searchTool],
      messages: [
        { role: "user", text: "laptop under 90k" },
        { role: "model", toolCalls: [{ id: "c1", name: "search_listings", args: { category: "laptop" }, signature: "sig-1" }] },
        { role: "tool", results: [{ id: "c1", name: "search_listings", result: { listings: [{ id: 7 }] } }] },
      ],
    });
    const contents = (fake.calls[0]!.params as { contents: unknown }).contents;
    expect(contents).toEqual([
      { role: "user", parts: [{ text: "laptop under 90k" }] },
      {
        role: "model",
        parts: [{ functionCall: { name: "search_listings", args: { category: "laptop" }, id: "c1" }, thoughtSignature: "sig-1" }],
      },
      {
        role: "user",
        parts: [{ functionResponse: { name: "search_listings", response: { listings: [{ id: 7 }] }, id: "c1" } }],
      },
    ]);
  });

  it("sends no tool config by default or for auto", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("a"), textResponse("b")] }, { keys: [KEY_A] });
    await provider.chatWithTools({ messages: [{ role: "user", text: "x" }], tools: [searchTool] });
    await provider.chatWithTools({ messages: [{ role: "user", text: "x" }], tools: [searchTool], toolChoice: "auto" });
    for (const call of fake.calls) expect((call.params as { config: Record<string, unknown> }).config["toolConfig"]).toBeUndefined();
  });

  it("maps toolChoice none and only to Gemini's function calling modes", async () => {
    const present = { name: "present_listings", description: "Show cards", parameters: z.object({ message: z.string() }) };
    const { provider, fake } = setup({ [KEY_A]: [textResponse("a"), textResponse("b")] }, { keys: [KEY_A] });
    await provider.chatWithTools({ messages: [{ role: "user", text: "x" }], tools: [searchTool, present], toolChoice: "none" });
    await provider.chatWithTools({ messages: [{ role: "user", text: "x" }], tools: [searchTool, present], toolChoice: { only: ["present_listings"] } });
    const configs = fake.calls.map((c) => (c.params as { config: Record<string, unknown> }).config["toolConfig"]);
    expect(configs).toEqual([
      { functionCallingConfig: { mode: "NONE" } },
      { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["present_listings"] } },
    ]);
  });

  it("refuses a toolChoice that names an undeclared tool, before calling Google", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("a")] }, { keys: [KEY_A] });
    await expect(
      provider.chatWithTools({ messages: [{ role: "user", text: "x" }], tools: [searchTool], toolChoice: { only: ["nope"] } }),
    ).rejects.toBeInstanceOf(LLMRequestError);
    expect(fake.calls).toHaveLength(0);
  });

  it("wraps a tool result that is not an object", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("ok")] }, { keys: [KEY_A] });
    await provider.chatWithTools({
      messages: [
        { role: "user", text: "x" },
        { role: "model", toolCalls: [{ name: "count", args: {} }] },
        { role: "tool", results: [{ name: "count", result: [1, 2, 3] }] },
      ],
    });
    const contents = (fake.calls[0]!.params as { contents: { parts: unknown[] }[] }).contents;
    expect(contents[2]!.parts).toEqual([{ functionResponse: { name: "count", response: { result: [1, 2, 3] } } }]);
  });

  it("returns text and tool calls together, and skips reasoning parts", async () => {
    const reply = {
      candidates: [
        {
          content: {
            parts: [
              { text: "private reasoning", thought: true },
              { text: "Let me search. " },
              { functionCall: { name: "search_listings", args: { category: "phone" } } },
            ],
          },
          finishReason: "STOP",
        },
      ],
    } as never;
    const { provider } = setup({ [KEY_A]: [reply] }, { keys: [KEY_A] });
    const out = await provider.chatWithTools({ messages: [{ role: "user", text: "phone" }], tools: [searchTool] });
    expect(out.text).toBe("Let me search. ");
    expect(out.toolCalls).toHaveLength(1);
  });

  it("treats a reply with neither text nor tool call as invalid output", async () => {
    const empty = { candidates: [{ content: { parts: [] }, finishReason: "MALFORMED_FUNCTION_CALL" }] } as never;
    const { provider } = setup({ [KEY_A]: [empty] }, { keys: [KEY_A] });
    await expect(ask(provider)).rejects.toThrow(/neither text nor a tool call.*MALFORMED_FUNCTION_CALL/);
  });

  it("rejects bad input before calling Google", async () => {
    const { provider, fake } = setup({ [KEY_A]: [textResponse("x")] }, { keys: [KEY_A] });
    await expect(provider.chatWithTools({ messages: [] })).rejects.toBeInstanceOf(LLMRequestError);
    await expect(provider.chatWithTools({ messages: [{ role: "user", text: "  " }] })).rejects.toBeInstanceOf(LLMRequestError);
    await expect(provider.chatWithTools({ messages: [{ role: "model" }] })).rejects.toBeInstanceOf(LLMRequestError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("embed", () => {
  it("returns [] for no texts without calling Google", async () => {
    const { provider, fake } = setup({ [KEY_A]: [] }, { keys: [KEY_A] });
    expect(await provider.embed([], { role: "document" })).toEqual([]);
    expect(fake.calls).toHaveLength(0);
  });

  it("gemini-embedding-001: sends a task type and 768 dimensions, and returns unit-length vectors", async () => {
    const { provider, fake } = setup({ [KEY_A]: [embeddingResponse([vec(DIM), vec(DIM, 3)])] }, { keys: [KEY_A] });
    const out = await provider.embed(["laptop one", "laptop two"], { role: "document" });

    const params = fake.calls[0]!.params as { model: string; contents: { parts: { text: string }[] }[]; config: Record<string, unknown> };
    expect(params.model).toBe("gemini-embedding-001");
    expect(params.config["taskType"]).toBe("RETRIEVAL_DOCUMENT");
    expect(params.config["outputDimensionality"]).toBe(DIM);
    expect(params.contents.map((c) => c.parts[0]!.text)).toEqual(["laptop one", "laptop two"]);

    expect(out).toHaveLength(2);
    for (const v of out) {
      expect(v).toHaveLength(DIM);
      expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    }
  });

  it("uses the query task type for questions", async () => {
    const { provider, fake } = setup({ [KEY_A]: [embeddingResponse([vec(DIM)])] }, { keys: [KEY_A] });
    await provider.embed(["laptop for design"], { role: "query" });
    expect((fake.calls[0]!.params as { config: Record<string, unknown> }).config["taskType"]).toBe("RETRIEVAL_QUERY");
  });

  it("gemini-embedding-2: no task type; the framing is in the text, one Content per text", async () => {
    const { provider, fake } = setup(
      { [KEY_A]: [embeddingResponse([vec(DIM)]), embeddingResponse([vec(DIM)])] },
      { keys: [KEY_A], models: { embed: "gemini-embedding-2" } },
    );
    await provider.embed(["HP 840 G5 16GB"], { role: "document" });
    await provider.embed(["laptop for coding"], { role: "query" });

    const [doc, query] = fake.calls.map((c) => c.params as { contents: { parts: { text: string }[] }[]; config: Record<string, unknown> });
    expect(doc!.contents[0]!.parts[0]!.text).toBe("title: none | text: HP 840 G5 16GB");
    expect(query!.contents[0]!.parts[0]!.text).toBe("task: search result | query: laptop for coding");
    expect(doc!.config["taskType"]).toBeUndefined();
    expect(query!.config["taskType"]).toBeUndefined();
  });

  it("splits large inputs into batches of 50 and keeps the order", async () => {
    const batchOf = (n: number, fill: number) => embeddingResponse(Array.from({ length: n }, () => vec(DIM, fill)));
    const { provider, fake } = setup({ [KEY_A]: [batchOf(50, 1), batchOf(20, 2)] }, { keys: [KEY_A] });
    const out = await provider.embed(Array.from({ length: 70 }, (_, i) => `text ${i}`), { role: "document" });
    expect(out).toHaveLength(70);
    expect(fake.calls).toHaveLength(2);
    expect((fake.calls[1]!.params as { contents: unknown[] }).contents).toHaveLength(20);
  });

  it("rotates keys per batch when one runs out of quota", async () => {
    const { provider, fake } = setup({ [KEY_A]: [quotaError()], [KEY_B]: [embeddingResponse([vec(DIM)])] });
    const out = await provider.embed(["x"], { role: "document" });
    expect(out).toHaveLength(1);
    expect(fake.keysUsed()).toEqual([KEY_A, KEY_B]);
  });

  it("rejects the wrong number of vectors, the wrong size, and an all-zero vector", async () => {
    const wrongCount = setup({ [KEY_A]: [embeddingResponse([vec(DIM)])] }, { keys: [KEY_A] });
    await expect(wrongCount.provider.embed(["a", "b"], { role: "document" })).rejects.toThrow(/Asked for 2 embeddings, got 1/);

    const wrongSize = setup({ [KEY_A]: [embeddingResponse([vec(3072)])] }, { keys: [KEY_A] });
    await expect(wrongSize.provider.embed(["a"], { role: "document" })).rejects.toThrow(/Expected 768-number embeddings, got 3072/);

    const zero = setup({ [KEY_A]: [embeddingResponse([vec(DIM, 0)])] }, { keys: [KEY_A] });
    await expect(zero.provider.embed(["a"], { role: "document" })).rejects.toThrow(/all-zero/);
  });

  it("rejects an empty text before calling Google", async () => {
    const { provider, fake } = setup({ [KEY_A]: [] }, { keys: [KEY_A] });
    await expect(provider.embed(["fine", "  "], { role: "document" })).rejects.toBeInstanceOf(LLMRequestError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("listModels", () => {
  it("lists model names with what each can do", async () => {
    const pager = (async function* () {
      yield { name: "models/some-flash", supportedActions: ["generateContent"] };
      yield { name: "models/some-embed", supportedActions: ["embedContent"] };
    })();
    const { provider } = setup({ [KEY_A]: [pager] }, { keys: [KEY_A] });
    expect(await provider.listModels()).toEqual([
      { name: "some-flash", actions: ["generateContent"] },
      { name: "some-embed", actions: ["embedContent"] },
    ]);
  });
});
