import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import { KeyPool, LlmSetupError, QuotaExhaustedError, TransientLlmError } from "./llm.ts";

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
});
