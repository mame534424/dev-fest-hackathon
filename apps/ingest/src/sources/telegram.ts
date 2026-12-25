import * as cheerio from "cheerio";
import type { CollectedPost, Collector } from "../contract.ts";
import { saysSold } from "../grounding.ts";
import { describeError, realSleep, seconds, type Sleep } from "../retry.ts";
import { telegramSellerKey } from "../sellerKey.ts";
import { fetchPage, PermanentFetchError } from "./http.ts";

// Reads the public web view of a channel, https://t.me/s/<channel>. No login, no API key.

export interface TelegramPage {
  posts: CollectedPost[];
  /** Lowest post ID on the page, counting posts without text. Used to ask for the page before it. */
  oldestId: number | null;
  /** Date of the oldest post on the page. */
  oldestDate: Date | null;
  /** IDs of posts the channel answered with just "sold". */
  soldIds: string[];
}

const SOLD_REPLY_MAX = 40; // "ሁሉም ተሽጠዋል", not a new advert that quotes an old one
export const SOLD_LINE = "SOLD (the shop's reply to this post)";

export function parseTelegramPage(html: string, channel: string): TelegramPage {
  const $ = cheerio.load(html);
  $("br").replaceWith("\n");
  const page: TelegramPage = { posts: [], oldestId: null, oldestDate: null, soldIds: [] };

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

    const [, repliedTo] = /\/(\d+)(?:\?|$)/.exec(message.find("a.tgme_widget_message_reply").attr("href") ?? "") ?? [];
    if (repliedTo && text.length <= SOLD_REPLY_MAX && saysSold(text)) page.soldIds.push(repliedTo);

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
  /** Posts the shop marked as sold in a reply. */
  sold: Set<string>;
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
      channel, found: new Map(), sold: new Set(), newestSeen: null, before: null, pages: 0, problem: null,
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
    // The reply doesn't name the product, so the advert itself carries the news. It then counts as edited.
    return all.flatMap(({ found, sold }) =>
      [...found.values()].map((post) => (sold.has(post.sourceAdId!) ? { ...post, text: `${post.text}\n${SOLD_LINE}` } : post)));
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
        for (const id of page.soldIds) progress.sold.add(id);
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

  #fetchPage(channel: string, before: number | null): Promise<string> {
    return fetchPage(`https://t.me/s/${channel}${before === null ? "" : `?before=${before}`}`, {
      ...this.#options,
      check: (res) => {
        // Private, missing or preview-disabled channels redirect to t.me/<channel>.
        if (res.url && !new URL(res.url).pathname.startsWith("/s/")) {
          throw new PermanentFetchError("no public web preview (private, renamed or missing channel)");
        }
      },
    });
  }
}
