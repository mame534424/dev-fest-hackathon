// Entry point: npm run <command> from the repo root. See README.md.
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { type CollectSummary, collectAll, savedTexts } from "./collect.ts";
import { ConfigError, geminiOptions, loadConfig } from "./config.ts";
import { createDb, type Db } from "./db.ts";
import { printReview, printSearch } from "./debug.ts";
import { clearEmbeddings, type EmbedSummary, embedMissing } from "./embed.ts";
import { GeminiLlm } from "./llm.ts";
import { type ProcessSummary, processPending, type RoundPolicy } from "./process.ts";
import { repeat } from "./schedule.ts";
import { loadSettings, type Settings } from "./settings.ts";
import { AddiyonCollector } from "./sources/addiyon.ts";
import { DagiComputersCollector } from "./sources/dagicomputers.ts";
import { FoyatCollector } from "./sources/foyat.ts";
import { TelegramCollector } from "./sources/telegram.ts";
import { summaryLine } from "./summary.ts";

const CONNECT_TIMEOUT_MS = 5000;

const config = orExit(loadConfig);

// Node gives each address of a host 500 ms to connect (t.me and Gemini have an IPv4 and an IPv6 one).
// On a slow connection that fails with "fetch failed" although the site is up.
setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_TIMEOUT_MS);

let llm: GeminiLlm | undefined;
const gemini = () =>
  (llm ??= new GeminiLlm({ ...geminiOptions(config), dailyRestMs: loadSettings().retry.dailyQuotaRestMinutes * 60_000 }));

// Settings are read again on every run, so channels can be changed while `watch` is running.
function collect(db: Db): Promise<CollectSummary> {
  const settings = loadSettings();
  const { addiyon, dagicomputers, foyat } = settings.sites;
  const site = {
    lookbackDays: settings.lookbackDays,
    delayMs: config.INGEST_DELAY_MS,
    fetchAttempts: settings.retry.fetchAttempts,
    maxWaitMs: settings.retry.maxWaitSeconds * 1000,
    sellerKeySalt: config.SELLER_KEY_SALT,
  };
  return collectAll(db, [
    new TelegramCollector({
      channels: settings.telegram.channels.map((c) => c.username),
      lookbackDays: settings.lookbackDays,
      maxPages: settings.maxPagesPerChannel,
      delayMs: config.INGEST_DELAY_MS,
      fetchAttempts: settings.retry.fetchAttempts,
      secondTryMs: settings.retry.firstWaitSeconds * 1000,
      maxWaitMs: settings.retry.maxWaitSeconds * 1000,
    }),
    ...(dagicomputers ? [new DagiComputersCollector({ ...site, ...dagicomputers })] : []),
    ...(foyat ? [new FoyatCollector({ ...site, ...foyat })] : []),
    ...(addiyon ? [new AddiyonCollector({ ...site, ...addiyon, categories: settings.categories, savedTexts: () => savedTexts(db, "addiyon") })] : []),
  ]);
}

const roundPolicy = ({ retry }: Settings): RoundPolicy => ({
  rounds: retry.rounds,
  firstWaitMs: retry.firstWaitSeconds * 1000,
  maxWaitMs: retry.maxWaitSeconds * 1000,
  endRoundAfterFailures: retry.endRoundAfterFailures,
  quotaWaits: retry.quotaWaits,
});

function extract(db: Db): Promise<ProcessSummary> {
  const settings = loadSettings();
  return processPending(db, gemini(), {
    categories: settings.categories,
    stores: new Map(settings.telegram.channels.flatMap((c) => (c.storeName ? [[c.username.toLowerCase(), c.storeName]] : []))),
    delayMs: config.INGEST_DELAY_MS,
    cooldownMs: config.GEMINI_KEY_COOLDOWN_MS,
    postsPerRequest: settings.postsPerRequest,
    retry: roundPolicy(settings),
  });
}

function embed(db: Db): Promise<EmbedSummary> {
  return embedMissing(db, gemini(), {
    delayMs: config.INGEST_DELAY_MS,
    cooldownMs: config.GEMINI_KEY_COOLDOWN_MS,
    retry: roundPolicy(loadSettings()),
  });
}

/** `embed` fills in what is missing, `embed --all` makes every vector again. */
async function embedCommand(db: Db, args: string[]): Promise<void> {
  if (args.some((a) => a !== "--all")) throw new Error(`unknown option ${args.join(" ")}, only --all is possible`);
  if (args.length > 0) {
    gemini(); // fail before clearing if the keys are missing
    console.log(`embed: cleared ${await clearEmbeddings(db)} vectors`);
  }
  await embed(db);
}

async function pipeline(db: Db): Promise<void> {
  gemini(); // fail before scraping if the keys are missing
  const collected = await collect(db);
  const extracted = await extract(db);
  const embedded = await embed(db);
  console.log(summaryLine(collected, extracted, embedded));
}

async function watch(db: Db): Promise<void> {
  gemini();
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      console.log("stopping after the current run (press Ctrl+C again to stop now)");
      stop.abort();
    });
  }
  const everyHours = loadSettings().scrapeEveryHours;
  console.log(`scraping every ${everyHours} hours`);
  await repeat(() => pipeline(db), { everyMs: everyHours * 3_600_000, signal: stop.signal });
}

const commands: Record<string, (db: Db, args: string[]) => Promise<unknown>> = {
  collect,
  extract,
  embed: embedCommand,
  pipeline,
  watch,
  review: (db, args) => printReview(db, Number(args[0]) || 20),
  search: (db, args) => printSearch(db, gemini(), args.join(" ") || "laptop for design"),
};

function orExit<T>(load: () => T): T {
  try {
    return load();
  } catch (err) {
    console.error(err instanceof ConfigError ? err.message : err);
    process.exit(1);
  }
}

const command = commands[process.argv[2] ?? ""];
if (!command) {
  console.error(`Commands: ${Object.keys(commands).join(", ")}`);
  process.exit(1);
}
const { retry } = orExit(loadSettings);
const db = createDb(config.DATABASE_URL, {
  attempts: retry.databaseAttempts,
  firstWaitMs: retry.databaseFirstWaitSeconds * 1000,
  maxWaitMs: retry.maxWaitSeconds * 1000,
});
try {
  await command(db, process.argv.slice(3));
} catch (err) {
  console.error(`${process.argv[2]} failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
