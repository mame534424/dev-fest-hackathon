// Test helper: a scripted stand-in for the Gemini SDK. Not imported by app code.
import type { GenerateContentResponse } from "@google/genai";
import type { GeminiApi } from "./geminiProvider.ts";
import type { Logger } from "./types.ts";

export const KEY_A = "AIzaSyA_fake_key_number_one_000000000";
export const KEY_B = "AIzaSyB_fake_key_number_two_000000000";
export const KEY_C = "AIzaSyC_fake_key_number_three_0000000";

export interface RecordedCall {
  key: string;
  method: "generateContent" | "embedContent" | "list";
  params: Record<string, unknown>;
}

/** An error shaped like the SDK's ApiError. */
export function apiError(status: number, body: Record<string, unknown> | string = {}): Error {
  const message = typeof body === "string" ? body : JSON.stringify({ error: { code: status, ...body } });
  return Object.assign(new Error(message), { name: "ApiError", status });
}

export const quotaError = (retryDelay?: string) =>
  apiError(429, {
    status: "RESOURCE_EXHAUSTED",
    message: "You exceeded your current quota.",
    ...(retryDelay ? { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] } : {}),
  });

export const invalidKeyError = () =>
  apiError(400, { status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key." });

export const overloadedError = () =>
  apiError(503, { status: "UNAVAILABLE", message: "The model is overloaded. Please try again later." });

type Step = unknown | Error | ((params: Record<string, unknown>) => unknown);

/**
 * Per-key scripts: each call made with a key takes the next step from that key's list
 * (the last step repeats). A step is a response, an Error to throw, or a function of the params.
 */
export function fakeGemini(script: Record<string, Step[]>) {
  const calls: RecordedCall[] = [];
  const used = new Map<string, number>();

  function next(key: string, method: RecordedCall["method"], params: Record<string, unknown>) {
    calls.push({ key, method, params });
    const steps = script[key];
    if (!steps || steps.length === 0) throw new Error(`fakeGemini: no script for key ${key}`);
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    const step = steps[Math.min(n, steps.length - 1)];
    const value = typeof step === "function" ? (step as (p: Record<string, unknown>) => unknown)(params) : step;
    if (value instanceof Error) throw value;
    return value;
  }

  const clientFactory = (apiKey: string): GeminiApi =>
    ({
      generateContent: async (params: Record<string, unknown>) => next(apiKey, "generateContent", params),
      embedContent: async (params: Record<string, unknown>) => next(apiKey, "embedContent", params),
      list: async (params: Record<string, unknown>) => next(apiKey, "list", params),
    }) as unknown as GeminiApi;

  return { clientFactory, calls, keysUsed: () => calls.map((c) => c.key) };
}

export function textResponse(text: string, extra: Partial<GenerateContentResponse> = {}): GenerateContentResponse {
  return { candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }], ...extra } as GenerateContentResponse;
}

export function toolCallResponse(
  calls: { name: string; args: Record<string, unknown>; id?: string; signature?: string }[],
  text?: string,
): GenerateContentResponse {
  const parts = [
    ...(text ? [{ text }] : []),
    ...calls.map((c) => ({
      functionCall: { name: c.name, args: c.args, ...(c.id ? { id: c.id } : {}) },
      ...(c.signature ? { thoughtSignature: c.signature } : {}),
    })),
  ];
  return { candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] } as GenerateContentResponse;
}

export function embeddingResponse(vectors: number[][]) {
  return { embeddings: vectors.map((values) => ({ values })) };
}

/** Vector of `dim` numbers that is not unit length (so tests can see normalisation). */
export const vec = (dim: number, fill = 2) => Array.from({ length: dim }, () => fill);

export function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return { lines, info: (m) => lines.push(m), warn: (m) => lines.push(m) };
}

/** A clock tests can move forward. */
export function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}
