import { type ChildProcess, spawn as nodeSpawn, type SpawnOptions } from "node:child_process";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

// Runs the ingestion pipeline (apps/ingest, `npm run pipeline`) as a separate process, one run at a time.
// A separate process keeps a crash or memory spike in ingestion away from the chat, and keeps apps/ingest unchanged.
// One Render instance serves the API, so an in-memory flag is enough to stop two runs at once.

/** apps/api/src/ingest or apps/api/dist/ingest -> repo root. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Only what npm and ingestion need. The bot token and chat keys never reach the child. */
const CHILD_ENV_KEYS = [
  "PATH", "HOME", "TMPDIR", "LANG",
  "DATABASE_URL", "SELLER_KEY_SALT", "GEMINI_INGEST_KEYS", "GEMINI_EXTRACT_MODEL", "GEMINI_EMBED_MODEL",
  "EMBEDDING_DIM", "GEMINI_KEY_COOLDOWN_MS", "INGEST_DELAY_MS",
] as const;

const TAIL_LINES = 30;
const KILL_GRACE_MS = 10_000;

export type IngestOutcome = "never_run" | "running" | "finished" | "failed" | "timed_out";

export interface IngestStatus {
  outcome: IngestOutcome;
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  /** The pipeline's own `run finished: ...` line, or null until it prints one. */
  summary: string | null;
  /** Last lines of output, newest last. */
  tail: string[];
}

export interface IngestRunner {
  /** Starts a run unless one is going. */
  start(): { started: boolean; status: IngestStatus };
  status(): IngestStatus;
  /** Stops a run in progress (API shutdown). */
  stop(): void;
}

export interface IngestRunnerOptions {
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  /** Stops the child and everything it started (npm starts tsx). */
  kill?: (child: ChildProcess, signal: NodeJS.Signals) => void;
  now?: () => Date;
  log?: (line: string) => void;
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid) process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(CHILD_ENV_KEYS.filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
}

export function createIngestRunner(options: IngestRunnerOptions): IngestRunner {
  const {
    timeoutMs,
    env = process.env,
    cwd = REPO_ROOT,
    spawn = nodeSpawn,
    kill = killGroup,
    now = () => new Date(),
    log = (line) => console.log(`[ingest] ${line}`),
  } = options;

  let state: IngestStatus = { outcome: "never_run", running: false, startedAt: null, finishedAt: null, exitCode: null, summary: null, tail: [] };
  let child: ChildProcess | null = null;
  let timedOut = false;
  const snapshot = (): IngestStatus => ({ ...state, tail: [...state.tail] });

  function onLine(line: string) {
    const text = line.trimEnd();
    if (!text) return;
    log(text);
    state.tail.push(text);
    if (state.tail.length > TAIL_LINES) state.tail.shift();
    if (text.startsWith("run finished")) state.summary = text;
  }

  function finish(outcome: IngestOutcome, exitCode: number | null) {
    if (!state.running) return;
    state = { ...state, outcome, running: false, finishedAt: now().toISOString(), exitCode };
    child = null;
    log(`run ended: ${outcome}${exitCode === null ? "" : ` (exit code ${exitCode})`}`);
  }

  return {
    start() {
      if (state.running) return { started: false, status: snapshot() };
      timedOut = false;
      state = { outcome: "running", running: true, startedAt: now().toISOString(), finishedAt: null, exitCode: null, summary: null, tail: [] };
      const proc = spawn("npm", ["run", "pipeline", "-w", "apps/ingest"], {
        cwd,
        env: childEnv(env),
        detached: true, // own process group, so a timeout stops tsx too
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = proc;
      if (proc.stdout) createInterface({ input: proc.stdout }).on("line", onLine);
      if (proc.stderr) createInterface({ input: proc.stderr }).on("line", onLine);
      const timer = setTimeout(() => {
        timedOut = true;
        log(`still running after ${Math.round(timeoutMs / 60_000)} min, stopping it`);
        kill(proc, "SIGTERM");
        setTimeout(() => kill(proc, "SIGKILL"), KILL_GRACE_MS).unref();
      }, timeoutMs);
      timer.unref();
      proc.on("error", (err) => {
        clearTimeout(timer);
        onLine(`could not start: ${err.message}`);
        finish("failed", null);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        finish(timedOut ? "timed_out" : code === 0 ? "finished" : "failed", code);
      });
      return { started: true, status: snapshot() };
    },
    status: snapshot,
    stop() {
      if (child) kill(child, "SIGTERM");
    },
  };
}
