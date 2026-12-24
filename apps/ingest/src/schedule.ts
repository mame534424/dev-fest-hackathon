// Repeats the pipeline while the process stays up.

export interface RepeatOptions {
  everyMs: number;
  signal: AbortSignal;
  log?: (message: string) => void;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/**
 * Runs now, then every `everyMs` counted from the start of each run. Runs never overlap: if one takes
 * longer than the interval, the next starts right after it. A failed run is logged and the next still happens.
 */
export async function repeat(run: () => Promise<void>, options: RepeatOptions): Promise<void> {
  const { everyMs, signal, log = console.log, now = Date.now, sleep = abortableSleep } = options;
  while (!signal.aborted) {
    const startedAt = now();
    try {
      await run();
    } catch (err) {
      log(`run failed: ${(err as Error).message}`);
    }
    if (signal.aborted) return;
    const next = Math.max(startedAt + everyMs, now());
    log(`next run at ${new Date(next).toISOString()}`);
    await sleep(next - now(), signal);
  }
}
