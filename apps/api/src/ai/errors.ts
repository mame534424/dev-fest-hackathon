// Errors thrown by the LLM layer. Callers (chat, extraction) decide what each one means:
// QuotaExhaustedError / KeysRejectedError / LLMTransientError -> fall back ("try browsing") or retry later.
// LLMInvalidOutputError -> the model answered, but not in the required shape (retry once with the issues).
// LLMRequestError -> our request or configuration is wrong; retrying will not help.

export class LLMError extends Error {
  override name = "LLMError";
}

/** No key is configured for this role (chat or ingest). */
export class NoKeysConfiguredError extends LLMError {
  override name = "NoKeysConfiguredError";
}

/** Every key is paused after hitting its quota. Try again after `retryAfterMs`. */
export class QuotaExhaustedError extends LLMError {
  override name = "QuotaExhaustedError";
  constructor(
    message: string,
    readonly retryAfterMs: number,
  ) {
    super(message);
  }
}

/** Google rejected every key (invalid, revoked or without access). Needs a human to fix the keys. */
export class KeysRejectedError extends LLMError {
  override name = "KeysRejectedError";
}

/** A timeout or overload that was still failing after one retry. */
export class LLMTransientError extends LLMError {
  override name = "LLMTransientError";
}

/** The model answered, but not in the shape we asked for (not JSON, wrong fields, blocked, empty). */
export class LLMInvalidOutputError extends LLMError {
  override name = "LLMInvalidOutputError";
  constructor(
    message: string,
    /** Short, human-readable problems; safe to send back to the model in a retry prompt. */
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

/** The request itself is wrong (unknown model, bad arguments, missing setting). Not retryable. */
export class LLMRequestError extends LLMError {
  override name = "LLMRequestError";
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}
