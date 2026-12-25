// Try the search from the terminal, against the database in DATABASE_URL. Read-only.
// Usage: npm run search -- "gaming laptop" --max 90000
//        npm run search -- --category laptop --max 50000 --ram 16 --condition new --brand hp
//        npm run search -- "laptop for design" --min 40000 --max 120000 --limit 10 --offset 10
// Flags: --category, --min, --max, --condition (new,used,refurbished), --ram, --storage, --brand,
//        --include-unstated (let listings that do not state RAM/storage through), --limit, --offset, --json
// A question (the text) needs GEMINI_CHAT_KEYS and GEMINI_EMBED_MODEL, and uses one embedding request.
import { parseArgs } from "node:util";
import { createGeminiProvider } from "../ai/index.ts";
import { loadConfig } from "../config.ts";
import { createPrismaClient } from "../db/client.ts";
import { createPrismaSql } from "../db/sql.ts";
import { parseListingsQuery } from "../search/filters.ts";
import { createSearchService } from "../search/searchListings.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    category: { type: "string" },
    min: { type: "string" },
    max: { type: "string" },
    condition: { type: "string" },
    ram: { type: "string" },
    storage: { type: "string" },
    brand: { type: "string" },
    "include-unstated": { type: "boolean" },
    limit: { type: "string" },
    offset: { type: "string" },
    json: { type: "boolean" },
  },
});

const parsed = parseListingsQuery({
  q: positionals.join(" "),
  category: values.category,
  budget_min: values.min,
  budget_max: values.max,
  condition: values.condition,
  min_ram_gb: values.ram,
  min_storage_gb: values.storage,
  brand: values.brand,
  include_unstated_specs: values["include-unstated"] ? "true" : undefined,
  limit: values.limit ?? "10",
  offset: values.offset,
});
if (!parsed.success) {
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join(".") || "(input)"}: ${issue.message}`);
  process.exit(1);
}

const config = loadConfig();
const prisma = createPrismaClient(config.DATABASE_URL);
const llm = createGeminiProvider(config, "chat");

try {
  const search = createSearchService({
    sql: createPrismaSql(prisma),
    excludeSeed: config.NODE_ENV === "production",
    embedModel: config.GEMINI_EMBED_MODEL,
    embedQuery: llm && config.GEMINI_EMBED_MODEL ? async (text) => (await llm.embed([text], { role: "query" }))[0] ?? [] : undefined,
  });
  const result = await search(parsed.data);

  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const price = (n: number | null, negotiable: boolean) => (n === null ? (negotiable ? "negotiable" : "no price") : `${n.toLocaleString("en-US")} ETB`);
    const age = (d: number | null) => (d === null ? "no date" : d === 0 ? "today" : `${d}d ago`);
    for (const [i, l] of result.listings.entries()) {
      const specs = ["cpu", "ram_gb", "storage_gb", "gpu"].flatMap((k) => (l.specs[k] === undefined ? [] : [k === "ram_gb" ? `${l.specs[k]}GB RAM` : k === "storage_gb" ? `${l.specs[k]}GB` : String(l.specs[k])])).join(", ");
      const match = l.similarity === null ? "" : `  match ${l.similarity}`;
      console.log(`${String(parsed.data.offset + i + 1).padStart(2)}. #${l.id} ${l.title}  |  ${price(l.priceEtb, l.priceNegotiable)}  |  ${l.condition === "UNKNOWN" ? "condition not stated" : l.condition.toLowerCase()}  |  ${age(l.freshness.ageDays)} (${l.freshness.label})${match}`);
      console.log(`      ${specs || "no specs stated"}  ${l.url}`);
    }
    const { meta } = result;
    console.log(`\n${result.listings.length} shown of ${result.total} matching.`);
    console.log(`order: ${meta.ranking === "semantic" ? "by match to your question and freshness" : "newest post first"}${meta.rankingNote ? `  (note: ${meta.rankingNote})` : ""}`);
    if (meta.conditionNotStated !== null) console.log(`${meta.conditionNotStated} of the matching listings do not state a condition (they are included).`);
    if (meta.hiddenBySpecUnknown > 0) console.log(`${meta.hiddenBySpecUnknown} more listing(s) pass your other filters but do not state RAM/storage. Add --include-unstated to see them.`);
  }
} finally {
  await prisma.$disconnect();
}
