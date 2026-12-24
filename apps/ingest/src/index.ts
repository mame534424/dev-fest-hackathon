// Entry point: npm run <command> from the repo root. See README.md.
import { collectAll } from "./collect.ts";
import { ConfigError, geminiOptions, loadConfig } from "./config.ts";
import { createDb, type Db } from "./db.ts";
import { printReview, printSearch } from "./debug.ts";
import { embedMissing } from "./embed.ts";
import { GeminiLlm } from "./llm.ts";
import { processPending } from "./process.ts";
import { repeat } from "./schedule.ts";
import { loadSettings } from "./settings.ts";
import { TelegramCollector } from "./sources/telegram.ts";

const config = orExit(loadConfig);
let llm: GeminiLlm | undefined;
const gemini = () => (llm ??= new GeminiLlm(geminiOptions(config)));

// Settings are read again on every run, so channels can be changed while `watch` is running.
async function collect(db: Db): Promise<void> {
  const settings = loadSettings();
  await collectAll(db, [
    new TelegramCollector({
      channels: settings.telegram.channels.map((c) => c.username),
      lookbackDays: settings.lookbackDays,
      maxPages: settings.maxPagesPerChannel,
      delayMs: config.INGEST_DELAY_MS,
    }),
  ]);
}

async function extract(db: Db): Promise<void> {
  const settings = loadSettings();
  await processPending(db, gemini(), {
    categories: settings.categories,
    stores: new Map(settings.telegram.channels.flatMap((c) => (c.storeName ? [[c.username.toLowerCase(), c.storeName]] : []))),
    delayMs: config.INGEST_DELAY_MS,
    cooldownMs: config.GEMINI_KEY_COOLDOWN_MS,
  });
}

async function embed(db: Db): Promise<void> {
  await embedMissing(db, gemini(), { delayMs: config.INGEST_DELAY_MS });
}

async function pipeline(db: Db): Promise<void> {
  gemini(); // fail before scraping if the keys are missing
  await collect(db);
  await extract(db);
  await embed(db);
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

const commands: Record<string, (db: Db, args: string[]) => Promise<void>> = {
  collect,
  extract,
  embed,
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
orExit(loadSettings);
const db = createDb(config.DATABASE_URL);
try {
  await command(db, process.argv.slice(3));
} catch (err) {
  console.error(`${process.argv[2]} failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
