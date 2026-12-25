// Checks that Gemini works with your keys, and shows key rotation.
// Usage: npm run llm:ping                    one chat call (1 request)
//        npm run llm:ping -- --full          also JSON output, tool calling and embeddings (about 6 requests)
//        npm run llm:ping -- --demo-bad-key  put a made-up key first, to watch it get rejected and skipped
//        npm run llm:ping -- --role=ingest   test the ingestion keys instead of the chat keys
// Free tiers allow few requests per day on some models, so --full is for setup, not for routine use.
import { z } from "zod";
import { createGeminiProvider, loadLlmConfig, type LLMProvider } from "../ai/index.ts";

const args = new Set(process.argv.slice(2));
const role = args.has("--role=ingest") ? "ingest" : "chat";
const full = args.has("--full");
const FAKE_KEY = "AIzaSyDEMO_not_a_real_key_for_rotation_test";

const config = loadLlmConfig();
const keys = role === "chat" ? config.GEMINI_CHAT_KEYS : config.GEMINI_INGEST_KEYS;
const allKeys = args.has("--demo-bad-key") ? [FAKE_KEY, ...keys] : keys;
const provider = allKeys.length > 0 ? createGeminiProvider(config, role, { keysOverride: allKeys }) : undefined;

if (!provider) {
  console.error(`No keys found. Set GEMINI_${role.toUpperCase()}_KEYS in .env (comma-separated), then run again.`);
  process.exit(1);
}

console.log(`Role: ${role}. Keys: ${keys.length}${args.has("--demo-bad-key") ? " + 1 made-up key" : ""}.`);
console.log(
  `Models: chat=${config.GEMINI_CHAT_MODEL ?? "(unset)"}, extract=${config.GEMINI_EXTRACT_MODEL ?? "(unset)"}, embed=${config.GEMINI_EMBED_MODEL ?? "(unset)"}`,
);
if (keys.length > 1) {
  console.log("Note: free-tier quota is per Google project. Keys from the same project share one quota, so rotating between them gains nothing.");
}

let failures = 0;
async function step(name: string, run: () => Promise<string>) {
  const started = Date.now();
  try {
    const detail = await run();
    console.log(`PASS ${name} (${Date.now() - started} ms): ${detail}`);
  } catch (err) {
    failures++;
    const e = err as Error;
    console.log(`FAIL ${name} (${Date.now() - started} ms): ${e.name}: ${e.message}`);
  }
}

await step("chat", async () => {
  const out = await provider.chatWithTools({ messages: [{ role: "user", text: "Reply with exactly one word: pong" }] });
  return JSON.stringify(out.text.trim());
});

if (full) {
  await step("structured JSON (nullable fields)", async () => {
    const schema = z.object({ city: z.string().nullable(), price_etb: z.number().nullable(), is_laptop: z.boolean() });
    const out = await provider.generateStructured({
      system: "Extract the fields. Use null when the text does not say.",
      prompt: "Post: HP EliteBook 840 G5 for sale in Bole, Addis Ababa. Price in DM.",
      schema,
    });
    return JSON.stringify(out);
  });

  await step("tool calling round-trip", () => toolRoundTrip(provider));

  await step("embeddings (relevance + Amharic)", () => embeddingCheck(provider));
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;

async function toolRoundTrip(llm: LLMProvider): Promise<string> {
  const search = {
    name: "search_listings",
    description: "Search electronics listings. Call it when the user states what they want and a budget.",
    parameters: z.object({
      category: z.enum(["laptop", "phone", "tv"]),
      budget_max: z.number().nullable().describe("Maximum price in Ethiopian birr, or null"),
    }),
  };
  const messages = [{ role: "user" as const, text: "I need a laptop and I can pay up to 90,000 birr." }];
  const first = await llm.chatWithTools({ system: "You help people buy electronics. Use the tool to find listings.", messages, tools: [search] });
  const call = first.toolCalls[0];
  if (!call) throw new Error(`The model did not call the tool (it said: ${JSON.stringify(first.text)})`);
  const args = search.parameters.parse(call.args);

  const second = await llm.chatWithTools({
    system: "You help people buy electronics. Use the tool to find listings.",
    tools: [search],
    messages: [
      ...messages,
      { role: "model", ...(first.text ? { text: first.text } : {}), toolCalls: first.toolCalls },
      { role: "tool", results: [{ name: call.name, ...(call.id ? { id: call.id } : {}), result: { listings: [{ id: 1, name: "Dell Latitude 7490", price_etb: 52000 }] } }] },
    ],
  });
  return `called ${call.name}(${JSON.stringify(args)}), signature ${call.signature ? "kept" : "none"}; then said ${JSON.stringify(second.text.trim().slice(0, 80))}`;
}

async function embeddingCheck(llm: LLMProvider): Promise<string> {
  const docs = await llm.embed(
    ["HP EliteBook 840 G5 laptop, Intel i5 8th gen, 16 GB RAM, 256 GB SSD, used", "Fresh roasted coffee beans from Sidama, 1 kg"],
    { role: "document" },
  );
  const [english, amharic] = await llm.embed(["a laptop for programming", "ለፕሮግራሚንግ የሚሆን ላፕቶፕ"], { role: "query" });
  if (!docs[0] || !docs[1] || !english || !amharic) throw new Error("missing vectors");
  const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
  const en = [dot(english, docs[0]), dot(english, docs[1])] as const;
  const am = [dot(amharic, docs[0]), dot(amharic, docs[1])] as const;
  const ok = en[0] > en[1] && am[0] > am[1];
  const summary = `dim ${docs[0].length}; English query: laptop ${en[0].toFixed(3)} vs coffee ${en[1].toFixed(3)}; Amharic query: laptop ${am[0].toFixed(3)} vs coffee ${am[1].toFixed(3)}`;
  if (!ok) throw new Error(`the laptop ad should score higher than the coffee ad. ${summary}`);
  return summary;
}
