import { describe, expect, it } from "vitest";
import { classifyError } from "./classifyError.ts";
import { apiError, invalidKeyError, overloadedError, quotaError } from "./fakeGemini.ts";

describe("classifyError", () => {
  it("429 is a quota error and reads Google's retry hint", () => {
    expect(classifyError(quotaError("34s"))).toMatchObject({ kind: "quota", status: 429, retryAfterMs: 34_000 });
    expect(classifyError(quotaError("0.5s")).retryAfterMs).toBe(500);
  });

  it("429 without a hint is still a quota error", () => {
    const result = classifyError(quotaError());
    expect(result.kind).toBe("quota");
    expect(result.retryAfterMs).toBeUndefined();
  });

  it("recognises RESOURCE_EXHAUSTED even when the status is missing", () => {
    expect(classifyError(new Error('{"error":{"status":"RESOURCE_EXHAUSTED"}}')).kind).toBe("quota");
  });

  it("reads the human 'retry in Ns' form too", () => {
    expect(classifyError(apiError(429, "Quota exceeded. Please retry in 12.2s.")).retryAfterMs).toBe(12_200);
  });

  it("an invalid key (400 API_KEY_INVALID) is a rejected key, not a bad request", () => {
    expect(classifyError(invalidKeyError()).kind).toBe("key_rejected");
    expect(classifyError(apiError(400, { message: "API key expired. Please renew the API key." })).kind).toBe("key_rejected");
  });

  it("401 and 403 are rejected keys", () => {
    expect(classifyError(apiError(401)).kind).toBe("key_rejected");
    expect(classifyError(apiError(403, { status: "PERMISSION_DENIED" })).kind).toBe("key_rejected");
  });

  it("500, 503, 504 and overload messages are transient", () => {
    expect(classifyError(overloadedError()).kind).toBe("transient");
    expect(classifyError(apiError(500)).kind).toBe("transient");
    expect(classifyError(apiError(504, { status: "DEADLINE_EXCEEDED" })).kind).toBe("transient");
  });

  it("network failures without a status are transient", () => {
    expect(classifyError(new TypeError("fetch failed")).kind).toBe("transient");
    expect(classifyError(Object.assign(new Error("The operation was aborted"), { name: "AbortError" })).kind).toBe("transient");
    expect(classifyError(new Error("connect ETIMEDOUT 1.2.3.4:443")).kind).toBe("transient");
  });

  it("other 4xx errors are request errors (unknown model, bad arguments)", () => {
    expect(classifyError(apiError(404, { status: "NOT_FOUND", message: "models/nope is not found" }))).toMatchObject({
      kind: "request",
      status: 404,
    });
    expect(classifyError(apiError(400, { status: "INVALID_ARGUMENT", message: "Bad schema" })).kind).toBe("request");
  });

  it("anything else is unknown, so our own bugs are not hidden", () => {
    expect(classifyError(new TypeError("Cannot read properties of undefined")).kind).toBe("unknown");
    expect(classifyError("boom").kind).toBe("unknown");
  });

  it("keeps the message to one trimmed line", () => {
    const result = classifyError(apiError(404, `line one\nline two ${"x".repeat(500)}`));
    expect(result.message).not.toContain("\n");
    expect(result.message.length).toBeLessThanOrEqual(301);
  });
});
