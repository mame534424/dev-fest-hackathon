// How text is sent to the embedding model. The backend does exactly the same in apps/api/src/ai/embedding.ts:
// if the two differ, search gets worse without any error. The formats are in CONTRACT.md.

/** A saved listing, or what a person searches for. */
export type EmbedRole = "document" | "query";

/** gemini-embedding-2 takes no task type: the task is written into the text. */
const usesPrefixes = (model: string) => /embedding-2/i.test(model);

export function frameText(model: string, role: EmbedRole, text: string): string {
  if (!usesPrefixes(model)) return text;
  return role === "query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

/** gemini-embedding-001 takes a task type instead. */
export function taskTypeFor(model: string, role: EmbedRole): string | undefined {
  if (usesPrefixes(model)) return undefined;
  return role === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT";
}
