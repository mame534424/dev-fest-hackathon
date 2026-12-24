// Entry point: npm run <command> from the repo root. See README.md.
import { collectAll } from "./collect.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createDb, type Db } from "./db.ts";
import { loadSettings } from "./settings.ts";
import { TelegramCollector } from "./sources/telegram.ts";

async function collect(db: Db): Promise<void> {
  const config = loadConfig();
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

const commands: Record<string, (db: Db) => Promise<void>> = { collect };

const name = process.argv[2] ?? "";
const command = commands[name];
if (!command) {
  console.error(`Usage: npm run <${Object.keys(commands).join(" | ")}>`);
  process.exit(1);
}
let db: Db | undefined;
try {
  loadSettings();
  db = createDb(loadConfig().DATABASE_URL);
  await command(db);
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exitCode = 1;
} finally {
  await db?.end();
}
