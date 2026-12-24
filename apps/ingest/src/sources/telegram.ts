import * as cheerio from "cheerio";
import type { CollectedPost, Collector } from "../contract.ts";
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
  delayMs: number;
  fetch?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

const DAY_MS = 86_400_000;

export class TelegramCollector implements Collector {
  readonly source = "telegram";
  readonly #options: Required<TelegramCollectorOptions>;

  constructor(options: TelegramCollectorOptions) {
    this.#options = {
      fetch: globalThis.fetch,
      now: () => new Date(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      log: console.log,
      ...options,
    };
  }

  async collect(): Promise<CollectedPost[]> {
    const all: CollectedPost[] = [];
    for (const [i, channel] of this.#options.channels.entries()) {
      if (i > 0) await this.#options.sleep(this.#options.delayMs);
      all.push(...(await this.#collectChannel(channel)));
    }
    return all;
  }

  /** Pages back until lookbackDays. On an error it keeps what it already has. */
  async #collectChannel(channel: string): Promise<CollectedPost[]> {
    const { lookbackDays, maxPages, delayMs, now, sleep, log } = this.#options;
    const cutoff = new Date(now().getTime() - lookbackDays * DAY_MS);
    const found = new Map<string, CollectedPost>();
    let newestSeen: Date | null = null;
    let before: number | null = null;
    let reachedEnd = false;

    try {
      for (let pageNo = 0; pageNo < maxPages; pageNo += 1) {
        if (pageNo > 0) await sleep(delayMs);
        const page = parseTelegramPage(await this.#fetchPage(channel, before), channel);
        for (const post of page.posts) {
          if (post.postedAt && (!newestSeen || post.postedAt > newestSeen)) newestSeen = post.postedAt;
          if (!post.postedAt || post.postedAt >= cutoff) found.set(post.url, post);
        }
        const noOlderPosts = page.oldestId === null || (before !== null && page.oldestId >= before);
        if (noOlderPosts || page.oldestId === 1 || (page.oldestDate && page.oldestDate < cutoff)) {
          reachedEnd = true;
          break;
        }
        before = page.oldestId;
      }
      if (!reachedEnd) log(`telegram ${channel}: stopped at maxPagesPerChannel (${maxPages}) before ${lookbackDays} days`);
    } catch (err) {
      log(`telegram ${channel}: ${(err as Error).message}; keeping ${found.size} posts`);
    }

    const newest = newestSeen ? `, newest post ${newestSeen.toISOString().slice(0, 10)}` : "";
    log(`telegram ${channel}: ${found.size} posts from the last ${lookbackDays} days${newest}`);
    return [...found.values()];
  }

  async #fetchPage(channel: string, before: number | null): Promise<string> {
    const url = `https://t.me/s/${channel}${before === null ? "" : `?before=${before}`}`;
    for (let attempt = 1; ; attempt += 1) {
      let problem: string;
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
        problem = `HTTP ${res.status}`;
        if (res.status < 500) throw new PermanentFetchError(problem); // includes 429: back off until the next run
      } catch (err) {
        if (err instanceof PermanentFetchError) throw err;
        problem = (err as Error).message;
      }
      if (attempt === 2) throw new Error(problem);
      await this.#options.sleep(this.#options.delayMs);
    }
  }
}

/** An answer that a second try would not change. */
class PermanentFetchError extends Error {}
