import { describe, expect, it } from "vitest";
import { KeysRejectedError, NoKeysConfiguredError, QuotaExhaustedError } from "./errors.ts";
import { fakeClock, KEY_A, KEY_B, KEY_C } from "./fakeGemini.ts";
import { KeyPool, type KeyPoolEvent } from "./keyPool.ts";

function pool(keys = [KEY_A, KEY_B, KEY_C], extra: { cooldownMs?: number; maxCooldownMs?: number } = {}) {
  const clock = fakeClock();
  const events: KeyPoolEvent[] = [];
  const p = new KeyPool(keys, { cooldownMs: 60_000, ...extra, now: clock.now, onEvent: (e) => events.push(e) });
  return { p, clock, events };
}

describe("KeyPool", () => {
  it("refuses to be created without keys", () => {
    expect(() => new KeyPool([], { cooldownMs: 1000 })).toThrow(NoKeysConfiguredError);
  });

  it("hands out keys round-robin", () => {
    const { p } = pool();
    const order = [1, 2, 3, 4, 5, 6].map(() => p.acquire().index);
    expect(order).toEqual([0, 1, 2, 0, 1, 2]);
  });

  it("skips a paused key and uses the others", () => {
    const { p } = pool();
    const first = p.acquire();
    p.reportQuota(first);
    const order = [1, 2, 3, 4].map(() => p.acquire().index);
    expect(order).toEqual([1, 2, 1, 2]);
  });

  it("brings a paused key back after the cooldown (and not a moment earlier)", () => {
    const { p, clock } = pool([KEY_A], { cooldownMs: 60_000 });
    p.reportQuota(p.acquire());

    clock.advance(59_999);
    expect(() => p.acquire()).toThrow(QuotaExhaustedError);
    clock.advance(1);
    expect(p.acquire().index).toBe(0);
  });

  it("throws QuotaExhaustedError with the time until the first key resumes", () => {
    const { p, clock } = pool([KEY_A, KEY_B], { cooldownMs: 60_000 });
    p.reportQuota(p.acquire());
    clock.advance(10_000);
    p.reportQuota(p.acquire());

    try {
      p.acquire();
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(QuotaExhaustedError);
      expect((err as QuotaExhaustedError).retryAfterMs).toBe(50_000); // key A resumes first
    }
  });

  it("doubles the pause on repeated quota errors, up to the maximum", () => {
    const { p, clock, events } = pool([KEY_A], { cooldownMs: 60_000, maxCooldownMs: 200_000 });
    const pauses: number[] = [];
    for (let i = 0; i < 4; i++) {
      p.reportQuota(p.acquire());
      const event = events.at(-1);
      if (event?.type === "paused") pauses.push(event.forMs);
      clock.advance(event?.type === "paused" ? event.forMs : 0);
    }
    expect(pauses).toEqual([60_000, 120_000, 200_000, 200_000]);
  });

  it("starts the doubling over after a success", () => {
    const { p, clock, events } = pool([KEY_A], { cooldownMs: 60_000 });
    p.reportQuota(p.acquire());
    clock.advance(60_000);
    p.reportSuccess(p.acquire());
    p.reportQuota(p.acquire());
    expect(events.map((e) => (e.type === "paused" ? e.forMs : 0))).toEqual([60_000, 60_000]);
  });

  it("uses Google's retry hint when it is longer than the cooldown", () => {
    const { p, events } = pool([KEY_A], { cooldownMs: 1000 });
    p.reportQuota(p.acquire(), 34_000);
    expect(events[0]).toMatchObject({ type: "paused", forMs: 34_000 });
  });

  it("counts several failures that arrive while the key is already paused only once", () => {
    const { p, events } = pool([KEY_A], { cooldownMs: 60_000 });
    const lease = p.acquire();
    p.reportQuota(lease);
    p.reportQuota(lease);
    p.reportQuota(lease);
    expect(events).toHaveLength(1);
  });

  it("drops a rejected key for good, even after time passes", () => {
    const { p, clock } = pool([KEY_A, KEY_B]);
    p.reportRejected(p.acquire()); // key A
    clock.advance(24 * 3600_000);
    expect([1, 2, 3].map(() => p.acquire().index)).toEqual([1, 1, 1]);
  });

  it("throws KeysRejectedError when every key was rejected", () => {
    const { p } = pool([KEY_A]);
    p.reportRejected(p.acquire());
    expect(() => p.acquire()).toThrow(KeysRejectedError);
  });

  it("emits events that never contain a key", () => {
    const { p, events } = pool();
    p.reportQuota(p.acquire());
    p.reportRejected(p.acquire());
    const text = JSON.stringify(events);
    for (const key of [KEY_A, KEY_B, KEY_C]) expect(text).not.toContain(key);
    expect(events).toEqual([
      { type: "paused", index: 0, total: 3, forMs: 60_000 },
      { type: "rejected", index: 1, total: 3 },
    ]);
  });

  it("reports counts for health checks", () => {
    const { p, clock } = pool();
    p.reportQuota(p.acquire());
    p.reportRejected(p.acquire());
    expect(p.status()).toEqual({ total: 3, available: 1, paused: 1, rejected: 1, nextResumeInMs: 60_000 });
    clock.advance(60_000);
    expect(p.status()).toMatchObject({ available: 2, paused: 0, nextResumeInMs: null });
  });

  it("redacts configured keys and anything shaped like a Google key", () => {
    const { p } = pool();
    const text = `bad ${KEY_A} and ${KEY_C} and AIzaSyZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ`;
    expect(p.redact(text)).toBe("bad [api-key] and [api-key] and [api-key]");
  });
});
