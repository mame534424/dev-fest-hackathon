// Test helper, not imported by app code: an LLMProvider whose chat replies are scripted step by step.
import type { ChatInput, ChatOutput, LLMProvider, ToolResult } from "../ai/types.ts";

export type Step = ChatOutput | Error | ((input: ChatInput) => ChatOutput | Error);

export const say = (text: string): ChatOutput => ({ text, toolCalls: [] });
export const call = (name: string, args: Record<string, unknown>, extra: { id?: string; text?: string } = {}): ChatOutput => ({
  text: extra.text ?? "",
  toolCalls: [{ name, args, ...(extra.id ? { id: extra.id } : {}) }],
});
export const calls = (...list: { name: string; args: Record<string, unknown> }[]): ChatOutput => ({ text: "", toolCalls: list });
export const present = (message: string, picks: { listing_id: number; reason: string }[]) => call("present_listings", { message, picks });

export function scriptedLlm(steps: Step[]) {
  const inputs: ChatInput[] = [];
  let i = 0;
  const llm: LLMProvider = {
    async chatWithTools(input) {
      // Copy the messages: the service keeps adding to its own list. Tools hold Zod schemas and are kept as they are.
      inputs.push({ ...input, messages: structuredClone(input.messages) });
      const step = steps[i++];
      if (step === undefined) throw new Error(`scriptedLlm: no step ${i} scripted`);
      const value = typeof step === "function" ? step(input) : step;
      if (value instanceof Error) throw value;
      return value;
    },
    generateStructured: async () => {
      throw new Error("not used");
    },
    embed: async () => {
      throw new Error("not used");
    },
  };

  /** The tool results the server sent back before model step `n` (0-based). */
  const toolResultsBefore = (n: number): ToolResult[] => {
    const messages = inputs[n]?.messages ?? [];
    const last = messages.at(-1);
    return last?.role === "tool" ? last.results : [];
  };

  return { llm, inputs, toolResultsBefore, stepsUsed: () => i };
}
