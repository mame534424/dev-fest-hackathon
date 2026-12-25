// Decides what a failed Gemini call means. The SDK throws ApiError with an HTTP `status`
// and a message that holds Google's JSON error body, e.g.
//   {"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"34s"}]}}
// Network failures (timeouts, resets) have no status.

export type ErrorKind =
  /** Out of free-tier quota. Rest this key and try the next one. */
  | "quota"
  /** The key itself is invalid, expired or revoked. Stop using it. */
  | "key_rejected"
  /** Timeout, overload or network trouble. Worth one retry. */
  | "transient"
  /** Our request is wrong (unknown model, bad arguments). Retrying will not help. */
  | "request"
  /** Not a Gemini error at all (a bug of ours). Let it propagate unchanged. */
  | "unknown";

export interface ClassifiedError {
  kind: ErrorKind;
  status?: number;
  /** Google's own "retry in N seconds" hint, when present. */
  retryAfterMs?: number;
  /** One line, trimmed. May still contain secrets: redact before logging. */
  message: string;
}

const NETWORK_PATTERN =
  /fetch failed|timed? ?out|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|terminated|network/i;

export function classifyError(err: unknown): ClassifiedError {
  const message = oneLine(err instanceof Error ? err.message : String(err));
  const status = readStatus(err);
  const name = err instanceof Error ? err.name : "";

  if (status === 429 || /RESOURCE_EXHAUSTED/.test(message)) {
    return withDefined({ kind: "quota", status, retryAfterMs: readRetryAfterMs(message), message });
  }

  if (
    status === 401 ||
    status === 403 ||
    /API_KEY_INVALID|API key not valid|API key expired|API key was reported as leaked|PERMISSION_DENIED/i.test(message)
  ) {
    return withDefined({ kind: "key_rejected", status, message });
  }

  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    /\bUNAVAILABLE\b|DEADLINE_EXCEEDED|overloaded/i.test(message)
  ) {
    return withDefined({ kind: "transient", status, message });
  }

  if (status !== undefined && status >= 400 && status < 500) {
    return withDefined({ kind: "request", status, message });
  }

  if (name === "AbortError" || name === "TimeoutError" || (status === undefined && NETWORK_PATTERN.test(message))) {
    return { kind: "transient", message };
  }

  return { kind: "unknown", message };
}

function readStatus(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const status = (err as { status?: unknown }).status;
  if (typeof status === "number" && Number.isInteger(status)) return status;
  // The SDK sometimes only carries the code inside the JSON body of the message.
  if (err instanceof Error) {
    const match = /"code"\s*:\s*(\d{3})/.exec(err.message);
    if (match?.[1]) return Number(match[1]);
  }
  return undefined;
}

function readRetryAfterMs(message: string): number | undefined {
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message) ?? /retry in (\d+(?:\.\d+)?)s/i.exec(message);
  if (!match?.[1]) return undefined;
  return Math.ceil(Number(match[1]) * 1000);
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
}

// Keeps `exactOptionalPropertyTypes`-style objects free of `undefined` fields.
function withDefined(value: ClassifiedError): ClassifiedError {
  const out: ClassifiedError = { kind: value.kind, message: value.message };
  if (value.status !== undefined) out.status = value.status;
  if (value.retryAfterMs !== undefined) out.retryAfterMs = value.retryAfterMs;
  return out;
}
