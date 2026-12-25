import * as cheerio from "cheerio";
import type { CollectedPost, Collector, ExtractedItem } from "../contract.ts";
import { describeError } from "../retry.ts";
import { hashedSellerKey } from "../sellerKey.ts";
import { formatPrice, joinLines, maybeLaptop, maybePhone, readItems, type SiteOptions, SiteReader, tidy } from "./site.ts";

// addiyon.com, a classifieds site. The category page lists the newest adverts first; each advert has its own page.

const ORIGIN = "https://addiyon.com";
const LISTS: Partial<Record<ExtractedItem["category"], { path: string; name: string; maybe: (title: string, price: number | null) => boolean }>> = {
  LAPTOP: { path: "/computers-laptops", name: "laptops", maybe: maybeLaptop },
  PHONE: { path: "/phones-tablets", name: "phones", maybe: maybePhone },
};
type List = NonNullable<(typeof LISTS)["LAPTOP"]>;
const MAX_PAGES = 20; // safety cap, a page holds 48 adverts

export interface AddiyonCard {
  path: string;
  title: string;
  price: number | null;
  postedAt: Date | null;
}

export function parseCategoryPage(html: string): AddiyonCard[] {
  const $ = cheerio.load(html);
  const cards = new Map<string, AddiyonCard>();
  $('a[aria-label^="Open listing:"]').each((_i, element) => {
    const card = $(element);
    const path = card.attr("href") ?? "";
    if (!path.startsWith("/listing/")) return;
    const date = new Date(card.find("time").attr("datetime") ?? "");
    cards.set(path, {
      path,
      title: card.attr("aria-label")!.replace("Open listing:", "").trim(),
      price: birr($, card.find("p")),
      postedAt: Number.isNaN(date.getTime()) ? null : date,
    });
  });
  return [...cards.values()];
}

/** The price stands in a <p> of its own. Joined with its neighbours, "Core i5" and "60,000 Birr" would read as 560,000. */
function birr($: cheerio.CheerioAPI, paragraphs: ReturnType<cheerio.CheerioAPI>): number | null {
  for (const p of paragraphs.get()) {
    const found = /^(\d[\d,]*)\s*Birr\b/.exec($(p).text().trim());
    if (found) return Number(found[1]!.replaceAll(",", ""));
  }
  return null;
}

/** The advert without the seller's name, which is never read. */
export function parseListingPage(html: string, path: string, salt: string): CollectedPost | null {
  const $ = cheerio.load(html);
  const title = $("h1").first();
  const top = title.closest("section");
  if (title.length === 0) return null;
  // Only this advert's part of the page: related adverts further down have prices too.
  const price = birr($, top.find("p"));
  const date = new Date(top.find("time").attr("datetime") ?? "");
  const section = (heading: string) => $("h2").filter((_i, h) => $(h).text().trim() === heading).first().parent();

  const details = section("Listing details").find("dt").get().map((dt) => `${$(dt).text().trim()}: ${$(dt).next("dd").text().trim()}`);
  const description = section("Description");
  description.find("h2, button").remove();
  description.find("br").replaceWith("\n");
  const location = section("Location");
  location.find("h2, button, a").remove();

  const seller = $('a[href^="/seller/"]').first().attr("href")?.split("/")[2];
  const adId = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.exec(path)?.[0] ?? path;
  return {
    source: "addiyon",
    channel: null,
    url: ORIGIN + path,
    text: joinLines(
      title.text().trim(),
      price !== null && formatPrice(price),
      location.text().trim() && `Location: ${location.text().trim()}`,
      ...details,
      tidy(description.text()),
    ),
    postedAt: Number.isNaN(date.getTime()) ? null : date,
    // Without a seller link, the advert is its own seller: never merged with someone else's.
    sellerKey: hashedSellerKey("addiyon", seller ?? `ad:${adId}`, salt),
    sourceAdId: adId,
  };
}

export interface AddiyonOptions extends SiteOptions {
  categories: readonly ExtractedItem["category"][];
  /** Newest adverts of each category looked at in one run. */
  maxListings: number;
  sellerKeySalt: string;
  /** Texts saved by earlier runs, by url. An advert is read again only when its price changed. */
  savedTexts: () => Promise<ReadonlyMap<string, string>>;
}

export class AddiyonCollector implements Collector {
  readonly source = "addiyon";
  incomplete: string[] = [];
  readonly #options: AddiyonOptions;

  constructor(options: AddiyonOptions) {
    this.#options = options;
  }

  async collect(): Promise<CollectedPost[]> {
    const { categories, savedTexts } = this.#options;
    const reader = new SiteReader(ORIGIN, this.#options);
    this.incomplete = [];
    const saved = await savedTexts();
    const all: CollectedPost[] = [];
    for (const category of new Set(categories)) {
      const list = LISTS[category];
      if (list) all.push(...await this.#collectList(reader, list, saved));
    }
    return all;
  }

  async #collectList(reader: SiteReader, list: List, saved: ReadonlyMap<string, string>): Promise<CollectedPost[]> {
    const { sellerKeySalt } = this.#options;
    const { cards, problem: listProblem } = await this.#newestCards(reader, list);
    const toRead = cards.filter((card) => {
      const text = saved.get(ORIGIN + card.path);
      return text === undefined || (card.price !== null && !text.split("\n").includes(formatPrice(card.price)));
    });
    const { items, problem } = await readItems(reader, toRead.map((c) => c.path), (html, path) => parseListingPage(html, path, sellerKeySalt));
    if ((listProblem ?? problem) && !this.incomplete.includes(this.source)) this.incomplete.push(this.source);
    reader.log(`addiyon: ${cards.length} recent ${list.name} listed, ${cards.length - toRead.length} already saved, ${items.length} read` +
      (listProblem ?? problem ? ` (incomplete: ${listProblem ?? problem})` : ""));
    return items;
  }

  /** Pages through the category until maxListings products or lookbackDays. */
  async #newestCards(reader: SiteReader, list: List): Promise<{ cards: AddiyonCard[]; problem: string | null }> {
    const { maxListings } = this.#options;
    const cards = new Map<string, AddiyonCard>();
    const seen = new Set<string>();
    const done = (problem: string | null = null) => ({ cards: [...cards.values()].slice(0, maxListings), problem });
    for (let page = 1; page <= MAX_PAGES && cards.size < maxListings; page += 1) {
      let found: AddiyonCard[];
      try {
        found = parseCategoryPage(await reader.get(page === 1 ? list.path : `${list.path}?page=${page}`));
      } catch (err) {
        return done(describeError(err));
      }
      if (page === 1 && found.length === 0) return done("no adverts on the category page, its layout may have changed");
      const fresh = found.filter((c) => !seen.has(c.path));
      if (fresh.length === 0) break;
      for (const card of fresh) {
        seen.add(card.path);
        const inTime = card.postedAt === null || card.postedAt >= reader.cutoff;
        if (inTime && list.maybe(card.title, card.price)) cards.set(card.path, card);
      }
      if (fresh.every((c) => c.postedAt !== null && c.postedAt < reader.cutoff)) break;
    }
    return done();
  }
}
