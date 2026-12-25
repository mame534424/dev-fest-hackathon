import { afterEach, describe, expect, it, vi } from "vitest";
import { frameText, taskTypeFor } from "./framing.ts";
import { GeminiLlm } from "./llm.ts";

describe("frameText and taskTypeFor", () => {
  it("writes the task into the text for gemini-embedding-2", () => {
    expect(frameText("gemini-embedding-2", "document", "HP laptop")).toBe("title: none | text: HP laptop");
    expect(frameText("gemini-embedding-2", "query", "cheap laptop")).toBe("task: search result | query: cheap laptop");
    expect(frameText("models/Gemini-Embedding-2-preview", "document", "x")).toBe("title: none | text: x");
    expect(taskTypeFor("gemini-embedding-2", "query")).toBeUndefined();
  });
  it("leaves the text plain and gives a task type for gemini-embedding-001", () => {
    expect(frameText("gemini-embedding-001", "document", "HP laptop")).toBe("HP laptop");
    expect(frameText("gemini-embedding-001", "query", "cheap laptop")).toBe("cheap laptop");
    expect(taskTypeFor("gemini-embedding-001", "document")).toBe("RETRIEVAL_DOCUMENT");
    expect(taskTypeFor("gemini-embedding-001", "query")).toBe("RETRIEVAL_QUERY");
  });
});

describe("GeminiLlm.embed", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** What reaches Gemini, with the network replaced. */
  async function sent(embedModel: string, role: "document" | "query") {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (_url: unknown, init: { body: string }) => {
      bodies.push(init.body);
      return new Response(JSON.stringify({ embeddings: [{ values: [1, 0] }] }), { headers: { "content-type": "application/json" } });
    });
    const llm = new GeminiLlm({ keys: ["test"], extractModel: "x", embedModel, embeddingDim: 2, cooldownMs: 0 });
    await llm.embed(["HP laptop"], role);
    expect(bodies).toHaveLength(1);
    return bodies[0]!;
  }

  it("sends the prefix to gemini-embedding-2, without a task type", async () => {
    const document = await sent("gemini-embedding-2", "document");
    expect(document).toContain('"title: none | text: HP laptop"');
    expect(document).not.toContain("RETRIEVAL");
    expect(await sent("gemini-embedding-2", "query")).toContain('"task: search result | query: HP laptop"');
  });
  it("sends plain text and a task type to gemini-embedding-001", async () => {
    const query = await sent("gemini-embedding-001", "query");
    expect(query).toContain('"HP laptop"');
    expect(query).toContain("RETRIEVAL_QUERY");
    expect(await sent("gemini-embedding-001", "document")).toContain("RETRIEVAL_DOCUMENT");
  });
});
