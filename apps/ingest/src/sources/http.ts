import { growingWait, seconds, type Sleep } from "../retry.ts";

/** Trying again in this run would not change the answer. */
export class PermanentFetchError extends Error {}

export interface FetchPageOptions {
  fetch: typeof fetch;
  /** Tries for one page. */
  fetchAttempts: number;
  /** The first wait before trying a page again. */
  delayMs: number;
  maxWaitMs: number;
  now: () => Date;
  sleep: Sleep;
  headers?: Record<string, string>;
  /** Throws if an answer with status 200 is still not the page asked for. */
  check?: (res: Response) => void;
}

/** Tries again after network errors, 5xx and 429, with growing waits or the wait the site asks for. */
export async function fetchPage(url: string, options: FetchPageOptions): Promise<string> {
  const { delayMs, maxWaitMs, fetchAttempts, sleep, now } = options;
  for (let failures = 1; ; failures += 1) {
    let problem: Error;
    let wait = growingWait(failures, delayMs, maxWaitMs);
    try {
      const res = await options.fetch(url, {
        signal: AbortSignal.timeout(20_000),
        headers: { "accept-language": "en", ...options.headers },
      });
      if (res.ok) {
        options.check?.(res);
        return await res.text();
      }
      if (res.status < 500 && res.status !== 429) throw new PermanentFetchError(`HTTP ${res.status}`);
      problem = new Error(`HTTP ${res.status}`);
      const asked = retryAfterMs(res.headers.get("retry-after"), now());
      if (asked !== null && asked > maxWaitMs) {
        throw new PermanentFetchError(`HTTP ${res.status}, asked to wait ${seconds(asked)}: left for the next run`);
      }
      wait = Math.max(wait, asked ?? 0);
    } catch (err) {
      if (err instanceof PermanentFetchError) throw err;
      problem = err as Error;
    }
    if (failures >= fetchAttempts) throw problem;
    await sleep(wait);
  }
}

/** The Retry-After header is a number of seconds or a date. */
function retryAfterMs(header: string | null, now: Date): number | null {
  if (!header) return null;
  const ms = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - now.getTime();
  return Number.isNaN(ms) ? null : Math.max(0, ms);
}
