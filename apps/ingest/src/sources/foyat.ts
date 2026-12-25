import * as cheerio from "cheerio";
import type { CollectedPost, Collector } from "../contract.ts";
import { describeError } from "../retry.ts";
import { hashedSellerKey } from "../sellerKey.ts";
import { formatPrice, joinLines, maybeLaptop, type SiteOptions, SiteReader } from "./site.ts";

// foyat.com, a classifieds site. Its list pages are open, but each advert's own page asks visitors to prove
// they are human. We leave those alone and use only what the list says: name, price and area.
// Off in ingest.config.json: a site that blocks automated reading is left alone unless it agrees.

const ORIGIN = "https://foyat.com";
const LIST = "/ethiopia/laptops"; // adverts of the last 7 days

export function parseListPage(html: string, salt: string): { posts: CollectedPost[]; pages: number } {
  const $ = cheerio.load(html);
  const posts: CollectedPost[] = [];
  $("li").each((_i, element) => {
    const item = $(element);
    const link = item.children('a[href*="/listing/"]').first();
    const id = /\/listing\/(\d+)$/.exec(link.attr("href") ?? "")?.[1];
    const title = link.text().trim();
    if (!id || !/\p{L}/u.test(title)) return;
    const amount = /(\d[\d,]*)\s*ETB/.exec(item.children("strong").text())?.[1];
    const price = amount ? Number(amount.replaceAll(",", "")) : null;
    if (!maybeLaptop(title, price)) return;
    const area = item.contents().last().text().split("·").pop()!.trim();
    const text = joinLines(title, price !== null && formatPrice(price), area && `Location: ${area}`);
    posts.push({
      source: "foyat",
      channel: null,
      url: `${ORIGIN}/listing/${id}`,
      text,
      postedAt: null, // the list gives no dates
      // The list doesn't say who sells it. The same words, price and area are taken as one seller's repost.
      sellerKey: hashedSellerKey("foyat", `ad:${text.toLowerCase()}`, salt),
      sourceAdId: id,
    });
  });
  return { posts, pages: Number(/Page \d+ of (\d+)/.exec($("body").text())?.[1] ?? 1) };
}

export interface FoyatOptions extends SiteOptions {
  maxPages: number;
  sellerKeySalt: string;
}

export class FoyatCollector implements Collector {
  readonly source = "foyat";
  incomplete: string[] = [];
  readonly #options: FoyatOptions;

  constructor(options: FoyatOptions) {
    this.#options = options;
  }

  async collect(): Promise<CollectedPost[]> {
    const { maxPages, sellerKeySalt } = this.#options;
    const reader = new SiteReader(ORIGIN, this.#options);
    const found = new Map<string, CollectedPost>();
    let problem: string | null = null;
    try {
      for (let page = 1, pages = 1; page <= Math.min(pages, maxPages); page += 1) {
        const list = parseListPage(await reader.get(page === 1 ? LIST : `${LIST}?page=${page}`), sellerKeySalt);
        if (page === 1 && list.posts.length === 0) throw new Error("no adverts on the list page, its layout may have changed");
        pages = list.pages;
        // Newest first, so of two reposts the newer stays.
        for (const post of list.posts) if (!found.has(post.sellerKey!)) found.set(post.sellerKey!, post);
      }
    } catch (err) {
      problem = describeError(err);
    }
    this.incomplete = problem ? [this.source] : [];
    reader.log(`foyat: ${found.size} laptops${problem ? ` (incomplete: ${problem})` : ""}`);
    return [...found.values()];
  }
}
