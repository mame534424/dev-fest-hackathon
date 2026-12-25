import * as cheerio from "cheerio";
import type { CollectedPost, Collector } from "../contract.ts";
import { hashedSellerKey, telegramSellerKey } from "../sellerKey.ts";
import { formatPrice, joinLines, readItems, type SiteOptions, SiteReader, tidy } from "./site.ts";

// dagicomputers.com, one shop's own website. Its sitemap says when each product page was last changed.
// Off in ingest.config.json: on 25 December the site answered this reader with a bot check. If that happens
// the run stops reading the site and says why.

const ORIGIN = "https://dagicomputers.com";
const SITEMAP = "/product-sitemap.xml";

/** Paths of product pages changed since `cutoff`, newest first. */
export function parseSitemap(xml: string, cutoff: Date): string[] {
  const $ = cheerio.load(xml, { xml: true });
  return $("url")
    .get()
    .map((url) => ({ loc: $(url).children("loc").text().trim(), changed: new Date($(url).children("lastmod").text().trim()) }))
    .filter(({ loc, changed }) => loc.startsWith(`${ORIGIN}/product/`) && changed >= cutoff)
    .sort((a, b) => b.changed.getTime() - a.changed.getTime())
    .map(({ loc }) => new URL(loc).pathname);
}

export function parseProductPage(html: string, path: string, sellerKey: string): CollectedPost | null {
  const $ = cheerio.load(html);
  const heading = $("h1.product_title").first().text().trim();
  if (!heading) return null;
  // "Lenovo Thinkpad T14 (Call for Price Update and Availability)": the shop says the price may be old.
  const callFirst = /\(\s*call for[^)]*\)/i;
  const title = heading.replace(callFirst, "").trim();
  const price = $("p.price").first();
  price.find("del").remove(); // the price before a discount
  const amount = Number(price.find(".amount").first().text().replace(/[^\d.]/g, ""));

  const description = $(".woocommerce-product-details__short-description").first();
  description.find("br").replaceWith("\n");
  const published = new Date(/"datePublished":"([^"]+)"/.exec(html)?.[1] ?? "");
  const slug = path.split("/").filter(Boolean).pop()!;
  return {
    source: "dagicomputers",
    channel: null,
    url: `${ORIGIN}/product/${slug}`,
    text: joinLines(
      title,
      amount > 0 && formatPrice(amount),
      callFirst.test(heading) && "Seller's note: call to confirm the price and availability",
      // The page data calls every product new, also used ones, so no condition is taken from it.
      $("p.stock.out-of-stock").length > 0 && "SOLD OUT",
      tidy(description.text()),
    ),
    postedAt: Number.isNaN(published.getTime()) ? null : published,
    sellerKey,
    sourceAdId: slug,
  };
}

export interface DagiComputersOptions extends SiteOptions {
  /** The shop's Telegram channel. The same laptop on both is then one listing, and the newer post wins. */
  telegramChannel: string | null;
  sellerKeySalt: string;
}

export class DagiComputersCollector implements Collector {
  readonly source = "dagicomputers";
  incomplete: string[] = [];
  readonly #options: DagiComputersOptions;

  constructor(options: DagiComputersOptions) {
    this.#options = options;
  }

  async collect(): Promise<CollectedPost[]> {
    const { telegramChannel, sellerKeySalt } = this.#options;
    const sellerKey = telegramChannel ? telegramSellerKey(telegramChannel) : hashedSellerKey(this.source, "shop", sellerKeySalt);
    const reader = new SiteReader(ORIGIN, this.#options);
    const sitemap = await reader.get(SITEMAP);
    if (!sitemap.includes(`${ORIGIN}/product/`)) throw new Error("no products in the sitemap, its layout may have changed");
    const paths = parseSitemap(sitemap, reader.cutoff);
    const { items, problem } = await readItems(reader, paths, (html, path) => parseProductPage(html, path, sellerKey));
    this.incomplete = problem ? [this.source] : [];
    reader.log(`dagicomputers: ${paths.length} products changed recently, ${items.length} read${problem ? ` (incomplete: ${problem})` : ""}`);
    return items;
  }
}
