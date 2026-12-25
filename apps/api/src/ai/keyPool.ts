import { KeysRejectedError, NoKeysConfiguredError, QuotaExhaustedError } from "./errors.ts";

// Hands out API keys in turn and takes a key out of rotation when Google refuses it.
// Keys never leave this class except inside a lease, and never appear in events or messages.

export interface KeyLease {
  readonly key: string;
  /** Position in the configured list (0-based). Use `index + 1` when showing it to people. */
  readonly index: number;
}

export type KeyPoolEvent =
  | { type: "paused"; index: number; total: number; forMs: number }
  | { type: "rejected"; index: number; total: number };

export interface KeyPoolOptions {
  /** How long a key rests after its first quota error. Doubles on each repeat. */
  cooldownMs: number;
  /** Upper limit for the doubling. Default 30 minutes. */
  maxCooldownMs?: number;
  /** Clock. Tests pass a fake one. */
  now?: () => number;
  onEvent?: (event: KeyPoolEvent) => void;
}

interface KeyState {
  pausedUntil: number;
  /** Quota errors in a row. Reset by a success. */
  failures: number;
  /** Refused as invalid or revoked. Stays out until the process restarts with new keys. */
  rejected: boolean;
}

const DEFAULT_MAX_COOLDOWN_MS = 30 * 60_000;

export class KeyPool {
  private readonly keys: readonly string[];
  private readonly state: KeyState[];
  private readonly cooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly now: () => number;
  private readonly onEvent: (event: KeyPoolEvent) => void;
  private cursor = 0;

  constructor(keys: readonly string[], options: KeyPoolOptions) {
    if (keys.length === 0) throw new NoKeysConfiguredError("No API keys configured.");
    this.keys = [...keys];
    this.state = this.keys.map(() => ({ pausedUntil: 0, failures: 0, rejected: false }));
    this.cooldownMs = options.cooldownMs;
    this.maxCooldownMs = options.maxCooldownMs ?? DEFAULT_MAX_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
    this.onEvent = options.onEvent ?? (() => {});
  }

  get size(): number {
    return this.keys.length;
  }

  /** The next usable key, in round-robin order. Throws when none is usable right now. */
  acquire(): KeyLease {
    const now = this.now();
    const total = this.keys.length;
    for (let step = 0; step < total; step++) {
      const index = (this.cursor + step) % total;
      const state = this.stateAt(index);
      if (!state.rejected && state.pausedUntil <= now) {
        this.cursor = (index + 1) % total;
        return { key: this.keyAt(index), index };
      }
    }

    const waiting = this.state.filter((s) => !s.rejected);
    if (waiting.length === 0) {
      throw new KeysRejectedError("Google rejected every configured API key. Check or replace them.");
    }
    const retryAfterMs = Math.max(1, Math.min(...waiting.map((s) => s.pausedUntil)) - now);
    throw new QuotaExhaustedError(
      `All ${waiting.length} usable API key(s) are paused after hitting their quota. Next one resumes in ${Math.ceil(retryAfterMs / 1000)}s.`,
      retryAfterMs,
    );
  }

  reportSuccess(lease: KeyLease): void {
    this.stateAt(lease.index).failures = 0;
  }

  /** The key hit its quota: rest it. `retryAfterMs` is Google's own hint, when it sent one. */
  reportQuota(lease: KeyLease, retryAfterMs?: number): void {
    const state = this.stateAt(lease.index);
    const now = this.now();
    // Several requests can fail on the same key at once. Count the pause only once.
    if (state.pausedUntil > now) return;

    state.failures += 1;
    const base = Math.max(this.cooldownMs, retryAfterMs ?? 0);
    const doubled = base * 2 ** Math.min(state.failures - 1, 20);
    const forMs = Math.min(doubled, Math.max(this.maxCooldownMs, base));
    state.pausedUntil = now + forMs;
    this.onEvent({ type: "paused", index: lease.index, total: this.keys.length, forMs });
  }

  /** Google said the key is invalid or revoked. It will not work again until it is replaced. */
  reportRejected(lease: KeyLease): void {
    const state = this.stateAt(lease.index);
    if (state.rejected) return;
    state.rejected = true;
    this.onEvent({ type: "rejected", index: lease.index, total: this.keys.length });
  }

  /** Counts for logs and health checks. */
  status(): { total: number; available: number; paused: number; rejected: number; nextResumeInMs: number | null } {
    const now = this.now();
    let available = 0;
    let paused = 0;
    let rejected = 0;
    let nextResume: number | null = null;
    for (const state of this.state) {
      if (state.rejected) rejected++;
      else if (state.pausedUntil > now) {
        paused++;
        nextResume = nextResume === null ? state.pausedUntil : Math.min(nextResume, state.pausedUntil);
      } else available++;
    }
    return {
      total: this.keys.length,
      available,
      paused,
      rejected,
      nextResumeInMs: nextResume === null ? null : nextResume - now,
    };
  }

  /** Replaces every configured key (and anything shaped like a Google API key) in `text`. */
  redact(text: string): string {
    let out = text;
    for (const key of this.keys) out = out.split(key).join("[api-key]");
    return out.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[api-key]");
  }

  private stateAt(index: number): KeyState {
    const state = this.state[index];
    if (!state) throw new RangeError(`No key at index ${index}`);
    return state;
  }

  private keyAt(index: number): string {
    const key = this.keys[index];
    if (key === undefined) throw new RangeError(`No key at index ${index}`);
    return key;
  }
}
