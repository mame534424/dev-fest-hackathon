import type { z } from "zod";

// What the rest of the app sees. Nothing here depends on Gemini, so a second provider
// (Groq, OpenRouter) can implement the same interface later.

export interface StructuredInput<T> {
  system?: string;
  /** The text to process. Untrusted text (scraped posts, pasted adverts) belongs here, never in `system`. */
  prompt: string;
  /** The reply must match this schema. Unknown values should be `null` in the schema, never guessed. */
  schema: z.ZodType<T>;
  /** Overrides GEMINI_EXTRACT_MODEL. */
  model?: string;
  temperature?: number;
}

/** A function the model may ask us to run. */
export interface ToolDeclaration {
  name: string;
  description: string;
  /** Zod object for the arguments. Also used to validate the arguments the model sends back. */
  parameters: z.ZodType;
}

export interface ToolCall {
  /** Set by Gemini when it supplies one; echo it back in the matching ToolResult. */
  id?: string;
  name: string;
  /** Unvalidated. Parse with the tool's Zod schema before use. */
  args: Record<string, unknown>;
  /** Opaque value Gemini 3 models need back with the call. Keep it when storing the model turn. */
  signature?: string;
}

export interface ToolResult {
  id?: string;
  name: string;
  /** Anything JSON-serialisable. Non-objects are wrapped as `{ result }` for Gemini. */
  result: unknown;
}

export type ChatMessage =
  | { role: "user"; text: string }
  /** A previous model turn: text, tool calls, or both. */
  | { role: "model"; text?: string; toolCalls?: ToolCall[] }
  /** Our answers to the tool calls of the previous model turn. */
  | { role: "tool"; results: ToolResult[] };

/**
 * Which tools the model may call in this step.
 * auto: it decides (default). none: text only. { only: [...] }: it must call one of these.
 */
export type ToolChoice = "auto" | "none" | { only: string[] };

export interface ChatInput {
  system?: string;
  messages: ChatMessage[];
  tools?: ToolDeclaration[];
  toolChoice?: ToolChoice;
  /** Overrides GEMINI_CHAT_MODEL. */
  model?: string;
  temperature?: number;
}

/** One model turn. The caller runs any `toolCalls` and calls again; it owns the loop and its limits. */
export interface ChatOutput {
  text: string;
  toolCalls: ToolCall[];
  finishReason?: string;
}

export interface EmbedOptions {
  /** Listings are embedded as "document", the user's question as "query". Same model, different framing. */
  role: "document" | "query";
}

export interface LLMProvider {
  /** JSON output validated against `input.schema`. Throws LLMInvalidOutputError when it does not match. */
  generateStructured<T>(input: StructuredInput<T>): Promise<T>;
  /** One conversation turn with optional function calling. */
  chatWithTools(input: ChatInput): Promise<ChatOutput>;
  /** One unit-length vector of EMBEDDING_DIM numbers per input text, in the same order. */
  embed(texts: string[], options: EmbedOptions): Promise<number[][]>;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
}
