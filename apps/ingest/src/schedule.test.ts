import { describe, expect, it } from "vitest";
import { repeat } from "./schedule.ts";

function simulate(durations: (number | Error)[], everyMs: number) {
  let clock = 0;
  const starts: number[] = [];
  const stop = new AbortController();
  const done = repeat(
    async () => {
      starts.push(clock);
      const d = durations[starts.length - 1];
      if (starts.length === durations.length) stop.abort();
      if (d instanceof Error) throw d;
      clock += d ?? 0;
    },
    { everyMs, signal: stop.signal, now: () => clock, sleep: async (ms) => void (clock += ms), log: () => {} },
  );
  return done.then(() => starts);
}

describe("repeat", () => {
  it("starts at once, then keeps the interval from start to start", async () => {
    expect(await simulate([10, 30, 10], 100)).toEqual([0, 100, 200]);
  });
  it("never overlaps: a long run is followed directly by the next", async () => {
    expect(await simulate([250, 10, 10], 100)).toEqual([0, 250, 350]);
  });
  it("keeps going after a failed run", async () => {
    expect(await simulate([new Error("database down"), 10], 100)).toEqual([0, 100]);
  });
  it("stops quickly when asked, even while waiting", async () => {
    const stop = new AbortController();
    let runs = 0;
    const done = repeat(async () => void (runs += 1), { everyMs: 3_600_000, signal: stop.signal, log: () => {} });
    setTimeout(() => stop.abort(), 5);
    await done;
    expect(runs).toBe(1);
  });
});
