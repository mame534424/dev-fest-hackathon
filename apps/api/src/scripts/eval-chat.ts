// Task 12: runs the Amharic eval (src/eval/chatEval.ts) through the REAL chat service: real Gemini
// (GEMINI_CHAT_KEYS, GEMINI_CHAT_MODEL) and the database in DATABASE_URL, as the app does.
// Usage: npm run eval:chat                         (every case)
//        npm run eval:chat -- --only am-brand-lenovo,latin-am-50k
//        npm run eval:chat -- --delay 8000          (ms between messages; the free tier allows few per minute)
// Writes eval/reports/chat-eval-<time>.md and .json in apps/api. The conversations are saved under a
// dedicated eval user (Telegram id 900000001), never under a real person.
// Exits with 1 when a check fails.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createGeminiProvider } from "../ai/index.ts";
import type { LLMProvider } from "../ai/types.ts";
import { createChatService } from "../chat/chatService.ts";
import { createChatStore } from "../chat/chatStore.ts";
import { loadConfig } from "../config.ts";
import { createPrismaClient } from "../db/client.ts";
import { createPrismaDatabase, createPrismaSql } from "../db/sql.ts";
import { createPrismaUserStore } from "../db/userStore.ts";
import { CASES, type CheckResult, checkStep, countSteps, type EvalCase, type Observed } from "../eval/chatEval.ts";
import { createListingReader } from "../search/listingReader.ts";
import { createSearchService, type SearchService } from "../search/searchListings.ts";

const EVAL_TELEGRAM_ID = 900_000_001;

const { values } = parseArgs({ options: { only: { type: "string" }, delay: { type: "string", default: "5000" } } });
const only = values.only ? new Set(values.only.split(",").map((s) => s.trim())) : null;
const delayMs = Number(values.delay);
const cases = only ? CASES.filter((c) => only.has(c.id)) : CASES;
if (cases.length === 0) {
  console.error(`No case matches --only. Cases: ${CASES.map((c) => c.id).join(", ")}`);
  process.exit(1);
}

const config = loadConfig();
const gemini = createGeminiProvider(config, "chat");
if (!gemini || !config.GEMINI_CHAT_MODEL) {
  console.error("Set GEMINI_CHAT_KEYS and GEMINI_CHAT_MODEL: the eval needs the real model.");
  process.exit(1);
}

// --- Recording: what the model asked for and what the search ran, per message -------------------
let current: { toolCalls: Observed["toolCalls"]; searches: Observed["searches"]; modelCalls: number; log: string[] } | null = null;

const llm: LLMProvider = {
  generateStructured: (input) => gemini.generateStructured(input),
  embed: (texts, options) => gemini.embed(texts, options),
  async chatWithTools(input) {
    if (current) current.modelCalls++;
    const out = await gemini.chatWithTools(input);
    for (const call of out.toolCalls) current?.toolCalls.push({ name: call.name, args: call.args });
    return out;
  },
};

const prisma = createPrismaClient(config.DATABASE_URL);
const sql = createPrismaSql(prisma);
const excludeSeed = config.NODE_ENV === "production";
const realSearch = createSearchService({
  sql,
  excludeSeed,
  embedModel: config.GEMINI_EMBED_MODEL,
  embedQuery: config.GEMINI_EMBED_MODEL ? async (text) => (await gemini.embed([text], { role: "query" }))[0] ?? [] : undefined,
});
const search: SearchService = async (filters) => {
  const result = await realSearch(filters);
  const { limit: _l, offset, ...rest } = filters;
  current?.searches.push({
    filters: { ...rest, ...(offset ? { offset } : {}) },
    total: result.total,
    returned: result.listings.length,
  });
  return result;
};

const chat = createChatService({
  llm,
  search,
  store: createChatStore(createPrismaDatabase(prisma)),
  cards: createListingReader({ sql, excludeSeed }),
  logger: {
    info: (m) => current?.log.push(m),
    warn: (m) => current?.log.push(`WARN ${m}`),
  },
});

interface StepReport {
  caseId: string;
  kind: string;
  step: number;
  message: string;
  meaning: string;
  conversationId: number | null;
  ms: number;
  modelCalls: number;
  observed: Observed | null;
  error: string | null;
  log: string[];
  checks: CheckResult[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** After this many errors in a row (database or network down), stop: the rest would fail the same way. */
const MAX_ERRORS_IN_A_ROW = 2;
let errorsInARow = 0;
let stopped: string | null = null;
const reports: StepReport[] = [];
const startedAt = new Date();

try {
  const user = await createPrismaUserStore(prisma).upsertByTelegramId({ telegramId: EVAL_TELEGRAM_ID, language: null });
  console.log(`Eval: ${cases.length} case(s), ${countSteps(cases)} message(s), model ${config.GEMINI_CHAT_MODEL}, eval user ${user.id}.\n`);
  let first = true;
  for (const c of cases) {
    if (stopped) break;
    await runCase(c, user.id);
  }

  async function runCase(c: EvalCase, userId: number) {
    let conversationId: number | undefined;
    for (const [i, step] of c.steps.entries()) {
      if (stopped) return;
      if (!first) await sleep(delayMs);
      first = false;
      current = { toolCalls: [], searches: [], modelCalls: 0, log: [] };
      const started = Date.now();
      let observed: Observed | null = null;
      let error: string | null = null;
      try {
        const reply = await chat({ userId, conversationId, message: step.message });
        conversationId = reply.conversationId;
        observed = {
          reply: reply.reply,
          suggestBrowse: reply.suggestBrowse,
          cards: reply.cards.map((card) => ({ id: card.id, title: card.title, brand: card.brand, priceEtb: card.priceEtb, reason: card.reason })),
          searches: current.searches,
          toolCalls: current.toolCalls,
        };
      } catch (err) {
        error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
      const checks = observed ? checkStep(step.expect, observed) : [{ name: "ran", pass: false, detail: error ?? "unknown error" }];
      const report: StepReport = {
        caseId: c.id,
        kind: c.kind,
        step: i + 1,
        message: step.message,
        meaning: step.meaning,
        conversationId: conversationId ?? null,
        ms: Date.now() - started,
        modelCalls: current.modelCalls,
        observed,
        error,
        log: current.log,
        checks,
      };
      reports.push(report);
      errorsInARow = error ? errorsInARow + 1 : 0;
      if (errorsInARow >= MAX_ERRORS_IN_A_ROW) stopped = `${errorsInARow} errors in a row, last: ${error?.split("\n").at(-1)}`;
      const failed = checks.filter((k) => !k.pass);
      console.log(`${failed.length === 0 ? "PASS" : "FAIL"}  ${c.id}#${i + 1}  ${step.message}`);
      if (observed) console.log(`      -> ${observed.reply.replace(/\s+/g, " ").slice(0, 160)}`);
      for (const f of failed) console.log(`      x ${f.name}: ${f.detail}`);
    }
  }
} finally {
  current = null;
  await prisma.$disconnect();
}

// --- Report ---------------------------------------------------------------------------------------
const passed = reports.filter((r) => r.checks.every((k) => k.pass)).length;
const stamp = startedAt.toISOString().slice(0, 16).replace(/:/g, "-");
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "eval", "reports");
await mkdir(dir, { recursive: true });
const base = join(dir, `chat-eval-${stamp}`);
await writeFile(`${base}.json`, JSON.stringify({ startedAt, model: config.GEMINI_CHAT_MODEL, embedModel: config.GEMINI_EMBED_MODEL, passed, total: reports.length, reports }, null, 2));
await writeFile(`${base}.md`, markdown());
const planned = countSteps(cases);
if (stopped) console.error(`\nStopped early (${stopped}). Ran ${reports.length} of ${planned} messages.`);
console.log(`\n${passed} of ${reports.length} messages passed every check. Report: ${base}.md`);
// Exit explicitly: an open database pool or a key cooldown timer must not keep the process alive.
process.exit(passed === planned && reports.length === planned ? 0 : 1);

function markdown(): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
  const lines: string[] = [
    `# Chat eval (Task 12), ${startedAt.toISOString()}`,
    "",
    `Model \`${config.GEMINI_CHAT_MODEL}\`, embeddings \`${config.GEMINI_EMBED_MODEL}\`. **${passed} of ${reports.length} messages passed every check.**${stopped ? ` Stopped early: ${stopped}.` : ""}`,
    "",
    "Amharic replies are checked by script, stray letters, filters and card prices; spelling and naturalness are for a native speaker to read below.",
    "",
    "| Case | # | Kind | Message | Result | Failed checks |",
    "|---|---|---|---|---|---|",
  ];
  for (const r of reports) {
    const failed = r.checks.filter((k) => !k.pass);
    lines.push(`| ${r.caseId} | ${r.step} | ${r.kind} | ${esc(r.message)} | ${failed.length === 0 ? "PASS" : "**FAIL**"} | ${esc(failed.map((f) => `${f.name} (${f.detail})`).join("; "))} |`);
  }
  for (const r of reports) {
    lines.push("", `## ${r.caseId} #${r.step}: ${r.checks.every((k) => k.pass) ? "PASS" : "FAIL"}`, "");
    lines.push(`- **User:** ${r.message}`, `- **Means:** ${r.meaning}`, `- **Conversation:** ${r.conversationId ?? "-"}, ${r.modelCalls} model call(s), ${(r.ms / 1000).toFixed(1)} s`);
    if (r.error) lines.push(`- **Error:** ${r.error}`);
    if (r.observed) {
      lines.push(`- **Reply:** ${r.observed.reply.replace(/\n+/g, " / ")}`);
      for (const t of r.observed.toolCalls) lines.push(`- Tool call \`${t.name}\` ${t.name === "present_listings" ? `(${Array.isArray(t.args["picks"]) ? t.args["picks"].length : 0} pick(s))` : `\`${JSON.stringify(t.args)}\``}`);
      for (const s of r.observed.searches) lines.push(`- Search ran: \`${JSON.stringify(s.filters)}\` -> ${s.total} matching, ${s.returned} returned`);
      for (const c of r.observed.cards) lines.push(`- Card #${c.id} ${c.title}, ${c.priceEtb === null ? "no price" : `${c.priceEtb} ETB`}: ${c.reason}`);
    }
    for (const w of r.log.filter((l) => l.startsWith("WARN"))) lines.push(`- Server: ${w}`);
    lines.push("", "| Check | Result | Detail |", "|---|---|---|");
    for (const k of r.checks) lines.push(`| ${esc(k.name)} | ${k.pass ? "pass" : "**fail**"} | ${esc(k.detail)} |`);
  }
  return `${lines.join("\n")}\n`;
}
