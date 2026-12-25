import type { EmbedOptions } from "./types.ts";

// The two Gemini embedding models want their input framed differently (see
// https://ai.google.dev/gemini-api/docs/embeddings). Documents and queries must be framed the
// same way every time, or search quality drops without any error. All embedding goes through here.

/** `gemini-embedding-2` takes no task type: the framing is written into the text. */
export function usesPromptPrefixes(model: string): boolean {
  return /embedding-2/i.test(model);
}

/** Text as it is sent to the model. Only `gemini-embedding-2` changes it. */
export function frameText(model: string, role: EmbedOptions["role"], text: string): string {
  if (!usesPromptPrefixes(model)) return text;
  return role === "query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

/** `gemini-embedding-001` takes a task type instead of a prefix. `gemini-embedding-2` rejects it. */
export function taskTypeFor(model: string, role: EmbedOptions["role"]): string | undefined {
  if (usesPromptPrefixes(model)) return undefined;
  return role === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT";
}

/**
 * Scales a vector to length 1. Google only normalises full-size (3072) vectors for
 * `gemini-embedding-001`; ours are cut to 768. Returns null for an all-zero vector.
 */
export function normalize(values: readonly number[]): number[] | null {
  let sum = 0;
  for (const v of values) sum += v * v;
  const length = Math.sqrt(sum);
  if (!Number.isFinite(length) || length === 0) return null;
  return values.map((v) => v / length);
}
