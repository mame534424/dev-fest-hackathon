// Compares one post per request with five, on posts that were already processed. Reads the database, never
// writes to it: the result goes to the JSON file given as the argument. Run it again to continue after a quota stop.
//   npm run compare:batch -w apps/ingest -- /path/outside/the/repo/compare.json
// To test on other posts, add the earlier result files: their posts are left out.
//   npm run compare:batch -w apps/ingest -- /path/compare-2.json /path/compare.json
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { geminiOptions, loadConfig } from "./config.ts";
import { createDb } from "./db.ts";
import { type ExtractOutcome, extractBatch, extractPost } from "./extract.ts";
import { GeminiLlm, type Llm, QuotaExhaustedError, TransientLlmError } from "./llm.ts";
import { describeError, realSleep } from "./retry.ts";
import { loadSettings } from "./settings.ts";

const SEED = "batch-test-1";
const SIZE = 5;
const PICK = { several: 8, one: 32, skipped: 10 };
const REPEAT = 10;

interface Post { id: number; url: string; channel: string; text: string; kind: string; name: string }
interface Call { posts: number[]; requests: number; ms: number; tokensIn: number; tokensOut: number; outcomes: Record<number, ExtractOutcome>; alone: number[] }
interface State { posts: Post[]; order: number[]; one: Call[]; batch: Call[]; again: Call[] }

const file = process.argv[2];
if (!file) throw new Error("Give the path of the result file");
const used: string[] = process.argv.slice(3).flatMap((f) => (JSON.parse(readFileSync(f, "utf8")) as State).posts.map((p) => p.url));
const config = loadConfig();
const { categories, retry } = loadSettings();
const llm = new GeminiLlm(geminiOptions(config));
let requests = 0;
let busyMs = 0;
const counted: Llm = {
  embedModel: llm.embedModel,
  embed: (texts, role) => llm.embed(texts, role),
  async generateJson(request) {
    requests += 1;
    const start = Date.now();
    try {
      return await llm.generateJson(request);
    } finally {
      busyMs += Date.now() - start;
    }
  },
};

/** The same posts every time: ordered by a hash of the seed, taking turns between channels. */
async function choose(): Promise<Pick<State, "posts" | "order">> {
  const db = createDb(config.DATABASE_URL);
  const { rows } = await db.query(
    `WITH p AS (
       SELECT r.id, r.url, r.channel, r.text_redacted AS text, count(l.id) AS items, coalesce(min(pr.brand || ' ' || pr.model), '') AS name,
              CASE WHEN r.status = 'SKIPPED' THEN 'skipped' WHEN count(l.id) > 1 THEN 'several' ELSE 'one' END AS kind
       FROM raw_posts r LEFT JOIN listings l ON l.raw_post_id = r.id LEFT JOIN products pr ON pr.id = l.product_id
       WHERE r.source <> 'seed' AND r.url <> ALL($2) AND (r.status = 'SKIPPED' OR (r.status = 'EXTRACTED' AND l.id IS NOT NULL)) GROUP BY r.id)
     SELECT id, url, channel, text, kind, name FROM (
       SELECT *, row_number() OVER (PARTITION BY kind, channel ORDER BY md5(url || $1)) AS turn FROM p) ranked
     ORDER BY turn, md5(channel || $1)`,
    [SEED, used],
  );
  await db.end();
  const take = (kind: string, n: number) => (rows as Post[]).filter((r) => r.kind === kind).slice(0, n);
  const several = take("several", PICK.several);
  // Similar laptops next to each other: those are the easiest to mix up.
  const laptops = [...several, ...take("one", PICK.one + PICK.several - several.length)].sort((a, b) => a.name.localeCompare(b.name));
  const skipped = take("skipped", PICK.skipped);
  const order: number[] = [];
  while (laptops.length + skipped.length > 0) order.push(...[...laptops.splice(0, SIZE - 1), ...skipped.splice(0, 1)].map((p) => p.id));
  const ids = new Set(order);
  return { posts: (rows as Post[]).filter((r) => ids.has(r.id)), order };
}

const state: State = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { ...(await choose()), one: [], batch: [], again: [] };
const save = () => writeFileSync(file, JSON.stringify(state, null, 1));
save();
const text = (id: number) => state.posts.find((p) => p.id === id)!.text;

/** Waits out short limits and outages. A daily limit ends the script; the file keeps what is done. */
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let failures = 1; ; failures += 1) {
    try {
      return await work();
    } catch (err) {
      const quota = err instanceof QuotaExhaustedError;
      if (!(quota || err instanceof TransientLlmError) || (quota && err.daily) || failures > 8) throw err;
      console.log(`${describeError(err)}, waiting`);
      await realSleep(quota ? (err.retryAfterMs ?? config.GEMINI_KEY_COOLDOWN_MS) : retry.firstWaitSeconds * 1000);
    }
  }
}

async function measure(ids: number[], work: (call: Call) => Promise<void>): Promise<Call> {
  const call: Call = { posts: ids, requests: 0, ms: 0, tokensIn: 0, tokensOut: 0, outcomes: {}, alone: [] };
  const before = { requests, busyMs, ...llm.tokens };
  await work(call);
  return Object.assign(call, {
    requests: requests - before.requests, ms: busyMs - before.busyMs,
    tokensIn: llm.tokens.input - before.input, tokensOut: llm.tokens.output - before.output,
  });
}

const askOne = (id: number) => patiently(() => extractPost(counted, text(id), categories));

async function runOneByOne(arm: Call[], ids: number[]): Promise<void> {
  for (const id of ids.slice(arm.length)) {
    arm.push(await measure([id], async (call) => void (call.outcomes[id] = await askOne(id))));
    save();
    await realSleep(config.INGEST_DELAY_MS);
  }
}

await runOneByOne(state.one, state.order);
for (let start = state.batch.length * SIZE; start < state.order.length; start += SIZE) {
  const ids = state.order.slice(start, start + SIZE);
  state.batch.push(await measure(ids, async (call) => {
    const accepted = await patiently(() => extractBatch(counted, ids.map((id) => ({ id, text: text(id) })), categories));
    for (const id of ids) {
      const outcome = accepted.get(id);
      if (!outcome) {
        call.alone.push(id);
        await realSleep(config.INGEST_DELAY_MS);
      }
      call.outcomes[id] = outcome ?? (await askOne(id));
    }
  }));
  save();
  await realSleep(config.INGEST_DELAY_MS);
}
await runOneByOne(state.again, state.order.filter((_, i) => i % Math.floor(state.order.length / REPEAT) === 0).slice(0, REPEAT));

for (const arm of ["one", "batch", "again"] as const) {
  const total = (pick: (c: Call) => number) => state[arm].reduce((sum, c) => sum + pick(c), 0);
  const failed = state[arm].flatMap((c) => Object.values(c.outcomes)).filter((o) => o.status === "FAILED").length;
  console.log(`${arm}: ${total((c) => c.posts.length)} posts, ${total((c) => c.requests)} requests, ${Math.round(total((c) => c.ms) / 1000)} s waiting for Gemini, ` +
    `${total((c) => c.tokensIn)} tokens in, ${total((c) => c.tokensOut)} out, ${total((c) => c.alone.length)} asked again alone, ${failed} failed`);
}
