import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import { BadRequestError, KeyPool, LlmSetupError, QuotaExhaustedError, readQuotaError, TransientLlmError } from "./llm.ts";

const fail = (status: number, message = "x") => new ApiError({ status, message });
const logs: string[] = [];
const log = (m: string) => void logs.push(m);

describe("KeyPool", () => {
  it("hands keys out in turn", async () => {
    const pool = new KeyPool(["a-secret", "b-secret"], 1000);
    const used: string[] = [];
    for (let i = 0; i < 3; i += 1) await pool.run(async (k) => used.push(k), log);
    expect(used).toEqual(["a-secret", "b-secret", "a-secret"]);
  });

  it("moves to the next key on 429, then gives up, then recovers after the cooldown", async () => {
    let now = 0;
    const pool = new KeyPool(["a-secret", "b-secret"], 1000, () => now);
    const limited = new Set(["a-secret"]);
    const call = async (k: string) => {
      if (limited.has(k)) throw fail(429);
      return k;
    };
    expect(await pool.run(call, log)).toBe("b-secret");
    limited.add("b-secret");
    await expect(pool.run(call, log)).rejects.toThrow(QuotaExhaustedError);
    limited.clear();
    await expect(pool.run(call, log)).rejects.toThrow(QuotaExhaustedError); // still resting
    now = 1000;
    expect(await pool.run(call, log)).toMatch(/secret/);
    expect(logs.join()).not.toContain("secret");
  });

  it("drops a rejected key, and says so when none are left", async () => {
    const pool = new KeyPool(["bad", "good"], 1000);
    const call = async (k: string) => {
      if (k === "bad") throw fail(400, "API key not valid");
      return k;
    };
    expect(await pool.run(call, log)).toBe("good");
    await expect(new KeyPool(["bad"], 1000).run(call, log)).rejects.toThrow(LlmSetupError);
  });

  it("tells temporary trouble from a wrong request", async () => {
    const pool = new KeyPool(["a"], 1000);
    await expect(pool.run(async () => { throw fail(503); }, log)).rejects.toThrow(TransientLlmError);
    await expect(pool.run(async () => { throw new Error("socket"); }, log)).rejects.toThrow(TransientLlmError);
    await expect(pool.run(async () => { throw fail(404, "model not found"); }, log)).rejects.toThrow(LlmSetupError);
  });

  const quotaBody = (quotaId: string, retryDelay?: string) => JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [
    { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId }] },
    ...(retryDelay ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] : []),
  ] } });
  const perMinute = "GenerateRequestsPerMinutePerProjectPerModel-FreeTier";
  const perDay = "GenerateRequestsPerDayPerProjectPerModel-FreeTier";

  it("reads the wait and the kind of limit from a 429", () => {
    expect(readQuotaError(quotaBody(perMinute, "34.2s"))).toEqual({ retryAfterMs: 34_200, daily: false });
    expect(readQuotaError(quotaBody(perDay, "12s"))).toEqual({ retryAfterMs: 12_000, daily: true });
    expect(readQuotaError("too many requests")).toEqual({ retryAfterMs: null, daily: false });
  });

  it("rests a key as long as Gemini asks, and for the daily rest after a daily limit", async () => {
    let now = 0;
    const pool = new KeyPool(["a", "b"], 1000, () => now, 500_000);
    const bodies: Record<string, string> = { a: quotaBody(perDay, "5s"), b: quotaBody(perMinute, "34s") };
    const call = async (k: string) => {
      if (bodies[k]) throw fail(429, bodies[k]);
      return k;
    };
    await expect(pool.run(call, log)).rejects.toMatchObject({ daily: false, retryAfterMs: 34_000 });
    now = 34_000;
    bodies.b = quotaBody(perDay);
    await expect(pool.run(call, log)).rejects.toMatchObject({ daily: true, retryAfterMs: 466_000 });
    now = 500_000;
    delete bodies.a;
    expect(await pool.run(call, log)).toBe("a");
  });

  it("tells a refused request from an unknown model", async () => {
    const pool = new KeyPool(["a"], 1000);
    await expect(pool.run(async () => { throw fail(400, "schema"); }, log)).rejects.toThrow(BadRequestError);
    await expect(pool.run(async () => { throw fail(404); }, log)).rejects.not.toBeInstanceOf(BadRequestError);
  });
});
