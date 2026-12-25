// Lists the Gemini models your keys can call, so you can fill in GEMINI_*_MODEL.
// Usage: npm run llm:models [-- --role=ingest]
import { createGeminiProvider, loadLlmConfig } from "../ai/index.ts";

const role = process.argv.includes("--role=ingest") ? "ingest" : "chat";
const config = loadLlmConfig();
const provider = createGeminiProvider(config, role);

if (!provider) {
  console.error(`No keys found. Set GEMINI_${role.toUpperCase()}_KEYS in .env (comma-separated).`);
  process.exit(1);
}

const models = await provider.listModels();
const generative = models.filter((m) => m.actions.includes("generateContent")).map((m) => m.name);
const embedding = models.filter((m) => m.actions.includes("embedContent")).map((m) => m.name);

console.log(`\nModels for GEMINI_CHAT_MODEL / GEMINI_EXTRACT_MODEL (${generative.length}):`);
for (const name of generative) console.log(`  ${name}`);
console.log(`\nModels for GEMINI_EMBED_MODEL (${embedding.length}):`);
for (const name of embedding) console.log(`  ${name}`);
console.log(
  "\nFree-tier limits differ per model and per project (see https://aistudio.google.com, 'Rate limits').\n" +
    "Prefer a Flash or Flash-Lite model for chat and extraction; they have the highest free limits.",
);
