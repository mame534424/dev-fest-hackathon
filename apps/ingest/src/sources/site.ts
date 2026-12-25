import { PLAUSIBLE } from "../contract.ts";
import { realSleep, type Sleep } from "../retry.ts";
import { fetchPage, PermanentFetchError } from "./http.ts";
import { type IsAllowed, parseRobots } from "./robots.ts";

// Shared by the website collectors: one request at a time, a pause between requests, robots.txt obeyed.

const AGENT = "laptop-listings-reader";
const BOT_CHECK = /id="lsrecaptcha-form"|_cf_chl_opt/;

export interface SiteOptions {
  lookbackDays: number;
  /** Pause between requests, and the first wait before trying a page again. */
  delayMs: number;
  /** Tries for one page. */
  fetchAttempts: number;
  maxWaitMs: number;
  fetch?: typeof fetch;
  now?: () => Date;
  sleep?: Sleep;
  log?: (message: string) => void;
}

export class SiteReader {
  readonly now: () => Date;
  readonly log: (message: string) => void;
  readonly #origin: string;
  readonly #options: Required<SiteOptions>;
  #allowed: IsAllowed | undefined;
  #started = false;

  constructor(origin: string, options: SiteOptions) {
    this.#origin = origin;
    this.#options = { fetch: globalThis.fetch, now: () => new Date(), sleep: realSleep, log: console.log, ...options };
    this.now = this.#options.now;
    this.log = this.#options.log;
  }

  /** The oldest date still inside lookbackDays. */
  get cutoff(): Date {
    return new Date(this.now().getTime() - this.#options.lookbackDays * 86_400_000);
  }

  /** Reads one page of the site. Throws PermanentFetchError if robots.txt doesn't allow it. */
  async get(path: string): Promise<string> {
    this.#allowed ??= await this.#readRobots();
    if (!this.#allowed(path)) throw new PermanentFetchError(`robots.txt does not allow ${path}`);
    return this.#request(path);
  }

  /** A site without a robots.txt has no rules. One that refuses to show it is left alone. */
  async #readRobots(): Promise<IsAllowed> {
    try {
      return parseRobots(await this.#request("/robots.txt"), AGENT);
    } catch (err) {
      if (err instanceof PermanentFetchError && err.message === "HTTP 404") return () => true;
      throw new Error(`robots.txt could not be read: ${(err as Error).message}`, { cause: err });
    }
  }

  async #request(path: string): Promise<string> {
    if (this.#started) await this.#options.sleep(this.#options.delayMs);
    this.#started = true;
    const page = await fetchPage(this.#origin + path, { ...this.#options, headers: { "user-agent": `${AGENT}/0.1` } });
    // Some sites answer a bot check with status 200. Its page is not data, and we don't try to get past it.
    if (BOT_CHECK.test(page)) throw new PermanentFetchError("the site asks visitors to prove they are human");
    return page;
  }
}

/** Laptop categories also hold parts and accessories. Gemini makes the final call; this saves reading obvious ones. */
export function maybeLaptop(title: string, price: number | null): boolean {
  if (price !== null && price < 5000) return false;
  return !/\b(monitor|charger|adapter|mouse|stand|desktop|all[- ]in[- ]one|printer|router|toner|projector|hard ?disk|flash|cooler|ram for|bag)\b/i.test(title);
}

/** The phone category also holds tablets and accessories, and prices typed with three zeros too many. */
export function maybePhone(title: string, price: number | null): boolean {
  const { min, max } = PLAUSIBLE.priceEtb.PHONE;
  if (price !== null && (price < min || price > max)) return false;
  return !/\b(tab|tablet|\w*tab|ipad|\w*pad|power ?bank|charger|adapter|cable|case|cover|protector|earbuds|\w*buds|airpods|headphones?|headset|speaker|smart ?watch|watch|sim card|holder)\b/i.test(title.replace(/\bwith\b.*/i, "")); // "iPhone 13 with charger" is a phone
}

/** A site that starts refusing item pages is left alone after this many in a row. */
const REFUSALS_IN_A_ROW = 3;

/** Reads item pages one by one. One bad page is skipped; when the site stops answering, the rest is left for the next run. */
export async function readItems<T>(reader: SiteReader, paths: string[], read: (html: string, path: string) => T | null) {
  const items: T[] = [];
  let problem: string | null = null;
  let inARow = 0;
  for (const path of paths) {
    try {
      const item = read(await reader.get(path), path);
      inARow = 0;
      if (item) items.push(item);
    } catch (err) {
      const { message } = err as Error;
      reader.log(`${path}: skipped: ${message}`);
      if (/^HTTP (404|410)$/.test(message)) continue; // the advert was taken down
      problem = message;
      if ((inARow += 1) >= REFUSALS_IN_A_ROW) break;
    }
  }
  return { items, problem };
}

/** The text of an element with one line per <br> or block, without empty lines. */
export const tidy = (text: string) => text.replace(/[ \t\u00a0]*\n\s*/g, "\n").trim();

/** The text a listing is saved with. Empty parts are left out. */
export const joinLines = (...lines: (string | null | undefined | false)[]) => lines.filter(Boolean).join("\n");

export const formatPrice = (etb: number) => `Price: ${Math.round(etb).toLocaleString("en-US")} ETB`;
