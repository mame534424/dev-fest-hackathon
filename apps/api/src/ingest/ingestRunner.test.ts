import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { childEnv, createIngestRunner } from "./ingestRunner.ts";

/** A child process we control: write lines, then end it. */
function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; pid: number };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 1234;
  const end = async (code: number | null) => {
    child.stdout.end();
    child.stderr.end();
    await new Promise((r) => setImmediate(r));
    child.emit("close", code);
  };
  return { child, end };
}

function setup(timeoutMs = 60_000) {
  const children: ReturnType<typeof fakeChild>[] = [];
  const calls: { command: string; args: string[]; options: SpawnOptions }[] = [];
  const kills: NodeJS.Signals[] = [];
  const runner = createIngestRunner({
    timeoutMs,
    env: { PATH: "/bin", DATABASE_URL: "postgres://x", SELLER_KEY_SALT: "s".repeat(16), BOT_TOKEN: "secret-bot", GEMINI_CHAT_KEYS: "chat-key" },
    cwd: "/repo",
    spawn: (command, args, options) => {
      calls.push({ command, args, options });
      const c = fakeChild();
      children.push(c);
      return c.child as unknown as ChildProcess;
    },
    kill: (_child, signal) => kills.push(signal),
    log: () => {},
  });
  return { runner, children, calls, kills };
}

const tick = () => new Promise((r) => setImmediate(r));

afterEach(() => vi.useRealTimers());

describe("ingest runner", () => {
  it("has never run at first", () => {
    expect(setup().runner.status()).toMatchObject({ outcome: "never_run", running: false, startedAt: null });
  });

  it("starts the pipeline from the repo root in its own process group", () => {
    const { runner, calls } = setup();
    expect(runner.start().started).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ command: "npm", args: ["run", "pipeline", "-w", "apps/ingest"] });
    expect(calls[0]!.options).toMatchObject({ cwd: "/repo", detached: true });
  });

  it("passes only what ingestion needs, never the bot token or chat keys", () => {
    const { runner, calls } = setup();
    runner.start();
    const env = calls[0]!.options.env!;
    expect(env).toMatchObject({ PATH: "/bin", DATABASE_URL: "postgres://x" });
    expect(env).not.toHaveProperty("BOT_TOKEN");
    expect(env).not.toHaveProperty("GEMINI_CHAT_KEYS");
    expect(childEnv({ GEMINI_INGEST_KEYS: "k", INGEST_SECRET: "x" })).toEqual({ GEMINI_INGEST_KEYS: "k" });
  });

  it("refuses a second run while one is going", () => {
    const { runner, calls } = setup();
    runner.start();
    const second = runner.start();
    expect(second.started).toBe(false);
    expect(second.status.running).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("keeps the run finished line and the last lines, then allows the next run", async () => {
    const { runner, children } = setup();
    runner.start();
    children[0]!.child.stdout.write("collect: 168 posts read\nrun finished: posts: 168 read, 26 new; left for the next run: nothing\n");
    await tick();
    await children[0]!.end(0);
    const status = runner.status();
    expect(status).toMatchObject({ outcome: "finished", running: false, exitCode: 0 });
    expect(status.summary).toBe("run finished: posts: 168 read, 26 new; left for the next run: nothing");
    expect(status.tail).toContain("collect: 168 posts read");
    expect(status.finishedAt).not.toBeNull();
    expect(runner.start().started).toBe(true);
  });

  it("reports a failed run with its exit code", async () => {
    const { runner, children } = setup();
    runner.start();
    children[0]!.child.stderr.write("pipeline failed: Set these in apps/ingest/.env: GEMINI_INGEST_KEYS\n");
    await tick();
    await children[0]!.end(1);
    expect(runner.status()).toMatchObject({ outcome: "failed", exitCode: 1, summary: null });
    expect(runner.status().tail.at(-1)).toContain("pipeline failed");
  });

  it("reports a process that could not start", () => {
    const { runner, children } = setup();
    runner.start();
    children[0]!.child.emit("error", new Error("spawn npm ENOENT"));
    expect(runner.status()).toMatchObject({ outcome: "failed", running: false });
    expect(runner.status().tail.at(-1)).toBe("could not start: spawn npm ENOENT");
  });

  it("stops a run that takes too long", async () => {
    vi.useFakeTimers();
    const { runner, children, kills } = setup(1_000);
    runner.start();
    vi.advanceTimersByTime(1_000);
    expect(kills).toEqual(["SIGTERM"]);
    vi.advanceTimersByTime(10_000);
    expect(kills).toEqual(["SIGTERM", "SIGKILL"]);
    vi.useRealTimers();
    await children[0]!.end(null);
    expect(runner.status()).toMatchObject({ outcome: "timed_out", running: false });
  });

  it("stop() ends a run in progress", () => {
    const { runner, kills } = setup();
    runner.stop();
    expect(kills).toEqual([]);
    runner.start();
    runner.stop();
    expect(kills).toEqual(["SIGTERM"]);
  });
});
