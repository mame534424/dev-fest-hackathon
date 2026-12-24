// Entry point for ingestion. Wire the steps here as they are built (see README.md, "Your tasks").
// Each source adapter lives in src/sources/ and implements Collector from contract.ts.
import { loadConfig } from "./config.ts";

const config = loadConfig();
console.log(`ingest ready (delay ${config.INGEST_DELAY_MS} ms, max pages ${config.MAX_PAGES}). Nothing to run yet.`);
