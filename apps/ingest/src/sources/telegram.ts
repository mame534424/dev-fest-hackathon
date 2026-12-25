import * as cheerio from "cheerio";
import type { CollectedPost, Collector } from "../contract.ts";
import { describeError, growingWait, realSleep, seconds, type Sleep } from "../retry.ts";
import { telegramSellerKey } from "../sellerKey.ts";

// Reads the public web view of a channel, https://t.me/s/<channel>. No login, no API key.

export interface TelegramPage {
  posts: CollectedPost[];
  /** Lowest post ID on the page, counting posts without text. Used to ask for the page before it. */
  oldestId: number | null;
  /** Date of the oldest post on the page. */
  oldestDate: Date | null;
}

export function parseTelegramPage(html: string, channel: string): TelegramPage {
  const $ = cheerio.load(html);
  $("br").replaceWith("\n");
  const page: TelegramPage = { posts: [], oldestId: null, oldestDate: null };

  $(".tgme_widget_message[data-post]").each((_i, element) => {
    const message = $(element);
    const id = Number(message.attr("data-post")?.split("/")[1]);
    if (!Number.isInteger(id) || id <= 0) return;

    const stamp = message.find(".tgme_widget_message_date time[datetime]").attr("datetime");
    const date = stamp ? new Date(stamp) : null;
    const postedAt = date && !Number.isNaN(date.getTime()) ? date : null;
    if (page.oldestId === null || id < page.oldestId) {
      page.oldestId = id;
      page.oldestDate = postedAt;
    }

    // Albums nest a second .js-message_text inside the first, so take only the outer one.
    // A quoted post uses .js-message_reply_text and is not this seller's offer.
    const text = message.find(".js-message_text").first().text().trim();
    if (!/\p{L}/u.test(text)) return; // photo only, or just emoji

    page.posts.push({
      source: "telegram",
      channel,
      url: `https://t.me/${channel}/${id}`,
      text,
      postedAt,
      sellerKey: telegramSellerKey(channel),
      sourceAdId: String(id),
    });
  });
  return page;
}

export interface TelegramCollectorOptions {
  channels: string[];
  lookbackDays: number;
  maxPages: number;
  /** Pause between requests, and the first wait before trying a page again. */
  delayMs: number;
  /** Tries for one page. */
  fetchAttempts: number;
  /** Wait before channels that failed get their second try. */
  secondTryMs: number;
  maxWaitMs: number;
  fetch?: typeof fetch;
  now?: () => Date;
  sleep?: Sleep;
  log?: (message: string) => void;
}

const DAY_MS = 86_400_000;

/** How far one channel has been read. A second try continues from here. */
interface Progress {
  channel: string;
  found: Map<string, CollectedPost>;
  newestSeen: Date | null;
  before: number | null;
  pages: number;
  /** null when the channel was read to the end. */
  problem: { message: string; tryAgain: boolean } | null;
}

export class TelegramCollector implements Collector {
  readonly source = "telegram";
  incomplete: string[] = [];
  readonly #options: Required<TelegramCollectorOptions>;

  constructor(options: TelegramCollectorOptions) {
    this.#options = {
      fetch: globalThis.fetch,
      now: () => new Date(),
      sleep: realSleep,
      log: console.log,
      ...options,
    };
  }

  /** Reads every channel. One that failed gets a second try after the others, from the page where it stopped. */
  async collect(): Promise<CollectedPost[]> {
    const { channels, delayMs, secondTryMs, lookbackDays, sleep, log } = this.#options;
    const all = channels.map((channel): Progress => ({
      channel, found: new Map(), newestSeen: null, before: null, pages: 0, problem: null,
    }));
    for (const [i, progress] of all.entries()) {
      if (i > 0) await sleep(delayMs);
      await this.#read(progress);
      const { channel, problem } = progress;
      log(`telegram ${channel}: ${problem ? `${problem.message}; ${progress.found.size} posts so far` : `${progress.found.size} posts`}`);
    }

    const failed = all.filter((p) => p.problem?.tryAgain);
    if (failed.length > 0) {
      log(`telegram: second try for ${failed.map((p) => p.channel).join(", ")} in ${seconds(secondTryMs)}`);
      await sleep(secondTryMs);
    }
    for (const [i, progress] of failed.entries()) {
      if (i > 0) await sleep(delayMs);
      await this.#read(progress);
    }

    this.incomplete = all.filter((p) => p.problem).map((p) => p.channel);
    for (const { channel, found, newestSeen, problem } of all) {
      const newest = newestSeen ? `, newest post ${newestSeen.toISOString().slice(0, 10)}` : "";
      const stopped = problem ? ` (incomplete: ${problem.message})` : "";
      log(`telegram ${channel}: ${found.size} posts from the last ${lookbackDays} days${newest}${stopped}`);
    }
    return all.flatMap((p) => [...p.found.values()]);
  }

  /** Pages back until lookbackDays. On an error the progress keeps what was read. */
  async #read(progress: Progress): Promise<void> {
    const { lookbackDays, maxPages, delayMs, now, sleep, log } = this.#options;
    const { channel, found } = progress;
    const cutoff = new Date(now().getTime() - lookbackDays * DAY_MS);
    progress.problem = null;
    try {
      for (let first = true; progress.pages < maxPages; first = false) {
        if (!first) await sleep(delayMs);
        const page = parseTelegramPage(await this.#fetchPage(channel, progress.before), channel);
        progress.pages += 1;
        for (const post of page.posts) {
          if (post.postedAt && (!progress.newestSeen || post.postedAt > progress.newestSeen)) progress.newestSeen = post.postedAt;
          if (!post.postedAt || post.postedAt >= cutoff) found.set(post.url, post);
        }
        const noOlderPosts = page.oldestId === null || (progress.before !== null && page.oldestId >= progress.before);
        if (noOlderPosts || page.oldestId === 1 || (page.oldestDate && page.oldestDate < cutoff)) return;
        progress.before = page.oldestId;
      }
      log(`telegram ${channel}: stopped at maxPagesPerChannel (${maxPages}) before ${lookbackDays} days`);
    } catch (err) {
      progress.problem = { message: describeError(err), tryAgain: !(err instanceof PermanentFetchError) };
    }
  }

  /** Tries again after network errors, 5xx and 429, with growing waits or the wait Telegram asks for. */
  async #fetchPage(channel: string, before: number | null): Promise<string> {
    const { delayMs, maxWaitMs, fetchAttempts, sleep, now } = this.#options;
    const url = `https://t.me/s/${channel}${before === null ? "" : `?before=${before}`}`;
    for (let failures = 1; ; failures += 1) {
      let problem: Error;
      let wait = growingWait(failures, delayMs, maxWaitMs);
      try {
        const res = await this.#options.fetch(url, {
          signal: AbortSignal.timeout(20_000),
          headers: { "accept-language": "en" },
        });
        // Private, missing or preview-disabled channels redirect to t.me/<channel>.
        if (res.ok && res.url && !new URL(res.url).pathname.startsWith("/s/")) {
          throw new PermanentFetchError("no public web preview (private, renamed or missing channel)");
        }
        if (res.ok) return await res.text();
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
}

/** The Retry-After header is a number of seconds or a date. */
function retryAfterMs(header: string | null, now: Date): number | null {
  if (!header) return null;
  const ms = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - now.getTime();
  return Number.isNaN(ms) ? null : Math.max(0, ms);
}

/** Trying again in this run would not change the answer. */
class PermanentFetchError extends Error {}
