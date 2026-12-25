import { describe, expect, it } from "vitest";
import { AddiyonCollector, parseListingPage } from "./addiyon.ts";
import { DagiComputersCollector, parseProductPage } from "./dagicomputers.ts";
import { FoyatCollector } from "./foyat.ts";
import { maybeLaptop, maybePhone } from "./site.ts";

const now = new Date("2026-12-25T00:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
const salt = "a-test-salt-of-enough-length";

/** Answers from a list of pages. A number is an HTTP status; a page not listed is a 404. */
function site(pages: Record<string, string | number>) {
  const requested: string[] = [];
  const waits: number[] = [];
  const logs: string[] = [];
  const all: Record<string, string | number> = { "/robots.txt": "User-agent: *\nAllow: /", ...pages };
  return {
    requested, waits, logs,
    options: {
      lookbackDays: 30, delayMs: 4000, fetchAttempts: 1, maxWaitMs: 60_000, sellerKeySalt: salt,
      now: () => now,
      sleep: async (ms: number) => void waits.push(ms),
      log: (m: string) => void logs.push(m),
      fetch: (async (url: string) => {
        const { pathname, search } = new URL(url);
        requested.push(pathname + search);
        const page = all[pathname + search] ?? 404;
        return typeof page === "number" ? new Response("", { status: page }) : new Response(page);
      }) as typeof fetch,
    },
  };
}

it("maybeLaptop drops accessories and very low prices", () => {
  expect(maybeLaptop("HP EliteBook 840 G5", 45_000)).toBe(true);
  expect(maybeLaptop("Dell Latitude", null)).toBe(true);
  expect(maybeLaptop("Aluminum Laptop Stand", 9_000)).toBe(false);
  expect(maybeLaptop("Laptop battery", 3_000)).toBe(false);
});

it("maybePhone drops tablets, accessories and impossible prices", () => {
  for (const title of ["Samsung Galaxy A05s 128GB", "Xiaomi 14 Ultra Camera Kit", "iPhone 13 with charger and case"]) expect(maybePhone(title, 20_000)).toBe(true);
  for (const title of ["Samsung Galaxy Tab S9 Ultra", "Apple iPad 9th Generation", "Huawei MatePad SE 11", "AirTab U25 Pro Tablet", "30000mAh Power Bank", "iPhone 13 case"]) {
    expect(maybePhone(title, 20_000)).toBe(false);
  }
  expect(maybePhone("Tecno Spark 30C", 19_500_000)).toBe(false);
});

const uuid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const card = (n: number, price: string, age: number, title = `Laptop ${n}`) => `
  <a href="/listing/laptop-${uuid(n)}"><img></a>
  <a aria-label="Open listing: ${title}" href="/listing/laptop-${uuid(n)}"><p>${title}</p><p>${price} Birr</p><p>Bole</p><time dateTime="${daysAgo(age)}">x</time></a>`;
const advert = (n: number, price: string) => `
  <section><time dateTime="${daysAgo(1)}">Posted</time><p>${price} Birr</p><h1>Laptop ${n}</h1></section>
  <section><h2>Location</h2><p>Bole</p><button>Show more</button><a href="https://maps.example">Show on Google Maps</a></section>
  <section><h2>Seller</h2><a href="/seller/seller-id-1">Abebe Kebede</a></section>
  <section><h2>Listing details</h2><dl><div><dt>RAM</dt><dd>16 GB</dd></div><div><dt>Condition</dt><dd>Used</dd></div></dl></section>
  <section><h2>Description</h2><p>Core i5<br>256GB SSD</p></section>
  <a href="/listing/other"><time dateTime="${daysAgo(9)}"></time><p>1,000 Birr</p></a>`;

describe("Addiyon", () => {
  const item = (n: number) => `/listing/laptop-${uuid(n)}`;
  const collector = (t: ReturnType<typeof site>, saved: [string, string][] = [], maxListings = 200) =>
    new AddiyonCollector({ categories: ["LAPTOP"], ...t.options, maxListings, savedTexts: async () => new Map(saved) });

  it("reads an advert without the seller's name, link or ID", () => {
    const post = parseListingPage(advert(1, "60,000"), item(1), salt)!;
    expect(post.text).toBe("Laptop 1\nPrice: 60,000 ETB\nLocation: Bole\nRAM: 16 GB\nCondition: Used\nCore i5\n256GB SSD");
    expect(post).toMatchObject({ url: `https://addiyon.com${item(1)}`, postedAt: new Date(daysAgo(1)), sourceAdId: uuid(1) });
    expect(post.sellerKey).toMatch(/^addiyon:[0-9a-f]{32}$/);
    expect(JSON.stringify(post)).not.toMatch(/Abebe|seller-id-1/);
  });

  it("pages until the look-back limit, pausing between all requests", async () => {
    const t = site({
      "/computers-laptops": card(1, "60,000", 1) + card(2, "900", 1),
      "/computers-laptops?page=2": card(3, "70,000", 40),
      [item(1)]: advert(1, "60,000"),
    });
    expect((await collector(t).collect()).map((p) => p.sourceAdId)).toEqual([uuid(1)]);
    expect(t.requested).toEqual(["/robots.txt", "/computers-laptops", "/computers-laptops?page=2", item(1)]);
    expect(t.waits).toEqual([4000, 4000, 4000]);
  });

  it("reads the phone category only when phones are switched on, with a limit of its own", async () => {
    const t = site({
      "/computers-laptops": card(1, "60,000", 1) + card(2, "60,000", 1),
      "/phones-tablets": card(3, "30,000", 1, "Galaxy A16") + card(4, "90,000", 1, "Galaxy Tab S9") + card(5, "31,000", 1, "Galaxy A17"),
      [item(1)]: advert(1, "60,000"),
      [item(3)]: advert(3, "30,000"),
    });
    const both = new AddiyonCollector({ ...t.options, categories: ["LAPTOP", "PHONE"], maxListings: 1, savedTexts: async () => new Map() });
    expect((await both.collect()).map((p) => p.sourceAdId)).toEqual([uuid(1), uuid(3)]);
    t.requested.length = 0;
    await collector(t, [], 1).collect();
    expect(t.requested).not.toContain("/phones-tablets");
  });

  it("reads only new adverts and ones with a new price", async () => {
    const t = site({
      "/computers-laptops": card(1, "60,000", 1) + card(2, "50,000", 1) + card(3, "40,000", 1),
      [item(2)]: advert(2, "50,000"),
      [item(3)]: advert(3, "40,000"),
    });
    const saved: [string, string][] = [
      [`https://addiyon.com${item(1)}`, "Laptop 1\nPrice: 60,000 ETB"],
      [`https://addiyon.com${item(2)}`, "Laptop 2\nPrice: 55,000 ETB"],
    ];
    expect((await collector(t, saved, 3).collect()).map((p) => p.sourceAdId)).toEqual([uuid(2), uuid(3)]);
    expect(t.requested).not.toContain(item(1));
  });

  it("stops asking when the site refuses, and keeps what it has", async () => {
    const ids = [1, 2, 3, 4, 5, 6];
    const t = site({
      "/computers-laptops": ids.map((n) => card(n, "60,000", 1)).join(""),
      [item(1)]: advert(1, "60,000"),
      ...Object.fromEntries(ids.slice(1).map((n) => [item(n), 403])),
    });
    const c = collector(t, [], 6);
    expect(await c.collect()).toHaveLength(1);
    expect(t.requested.filter((r) => r.startsWith("/listing/"))).toHaveLength(4);
    expect(c.incomplete).toEqual(["addiyon"]);
  });

  it("does not report an advert that was taken down as a problem", async () => {
    const t = site({ "/computers-laptops": card(1, "60,000", 1) + card(2, "60,000", 1), [item(2)]: advert(2, "60,000") });
    const c = collector(t, [], 2);
    expect(await c.collect()).toHaveLength(1);
    expect(c.incomplete).toEqual([]);
  });

  it("reads nothing when robots.txt forbids it or can't be read", async () => {
    for (const robots of ["User-agent: *\nDisallow: /", 403]) {
      const t = site({ "/robots.txt": robots, "/computers-laptops": card(1, "60,000", 1) });
      const c = collector(t);
      expect(await c.collect()).toEqual([]);
      expect(t.requested).toEqual(["/robots.txt"]);
      expect(c.incomplete).toEqual(["addiyon"]);
      expect(t.logs.join()).toContain("robots.txt");
    }
  });

  it("says so when the page layout changed", async () => {
    const t = site({ "/computers-laptops": "<html></html>" });
    await collector(t).collect();
    expect(t.logs.join()).toContain("layout may have changed");
  });
});

const product = (title: string, extra = "") => `
  <script type="application/ld+json">{"datePublished":"2026-12-20T10:00:00+03:00","itemCondition":"NewCondition"}</script>
  <h1 class="product_title entry-title">${title}</h1>
  <p class="price"><ins><span class="amount"><bdi>Br79,500.00</bdi></span></ins><del><span class="amount">Br82,000.00</span></del></p>${extra}
  <div class="woocommerce-product-details__short-description"><p>16GB DDR4<br />
512GB SSD</p></div>`;

describe("Dagi Computers", () => {
  it("takes the current price, keeps the shop's warning, and claims no condition", () => {
    const post = parseProductPage(product("ThinkPad T14 (Call for Price Update and Availability)"), "/product/t14-2/", "telegram:dagilaptop")!;
    expect(post.text).toBe("ThinkPad T14\nPrice: 79,500 ETB\nSeller's note: call to confirm the price and availability\n16GB DDR4\n512GB SSD");
    expect(post).toMatchObject({ url: "https://dagicomputers.com/product/t14-2", sourceAdId: "t14-2", postedAt: new Date("2026-12-20T07:00:00Z") });
  });
  it("stops at a bot check that comes with status 200", async () => {
    const t = site({ "/product-sitemap.xml": '<title>Bot Verification</title><form id="lsrecaptcha-form"></form>' });
    await expect(new DagiComputersCollector({ ...t.options, telegramChannel: null }).collect()).rejects.toThrow(/prove they are human/);
    expect(t.requested).toEqual(["/robots.txt", "/product-sitemap.xml"]);
  });
  it("marks a product that is out of stock", () => {
    expect(parseProductPage(product("T14", '<p class="stock out-of-stock">Out of stock</p>'), "/product/t14/", "x")!.text).toContain("SOLD OUT");
  });
  it("reads products changed inside the look-back time, as the same seller as the Telegram channel", async () => {
    const url = (slug: string, age: number) => `<url><loc>https://dagicomputers.com/product/${slug}/</loc><lastmod>${daysAgo(age)}</lastmod></url>`;
    const t = site({
      "/product-sitemap.xml": `<urlset>${url("old", 200)}${url("b", 3)}${url("a", 1)}</urlset>`,
      "/product/a/": product("A"),
      "/product/b/": product("B"),
    });
    const posts = await new DagiComputersCollector({ ...t.options, telegramChannel: "dagilaptop" }).collect();
    expect(posts.map((p) => [p.sourceAdId, p.sellerKey])).toEqual([["a", "telegram:dagilaptop"], ["b", "telegram:dagilaptop"]]);
  });
});

describe("Foyat", () => {
  const li = (id: number, title: string, price: string) =>
    `<li><a href="https://foyat.com/listing/${id}"><img src="x.jpg"> ${title}</a> – <strong>${price} ETB</strong> · Bole</li>`;

  it("reads the list pages only, and takes identical adverts as one", async () => {
    const t = site({
      "/ethiopia/laptops": `<ul>${li(9, "HP 840 G5", "55,000")}${li(8, "Laptop stand", "1,499")}</ul><p>Page 1 of 2</p>`,
      "/ethiopia/laptops?page=2": `<ul>${li(7, "HP 840 G5", "55,000")}${li(6, "HP 840 G5", "50,000")}</ul><p>Page 2 of 2</p>`,
    });
    const posts = await new FoyatCollector({ ...t.options, maxPages: 10 }).collect();
    expect(posts.map((p) => p.sourceAdId)).toEqual(["9", "6"]);
    expect(posts[0]).toMatchObject({ text: "HP 840 G5\nPrice: 55,000 ETB\nLocation: Bole", postedAt: null, url: "https://foyat.com/listing/9" });
    expect(t.requested).toEqual(["/robots.txt", "/ethiopia/laptops", "/ethiopia/laptops?page=2"]);
  });
  it("keeps the first page when the second fails", async () => {
    const t = site({ "/ethiopia/laptops": `${li(9, "HP 840 G5", "55,000")}Page 1 of 2`, "/ethiopia/laptops?page=2": 403 });
    const c = new FoyatCollector({ ...t.options, maxPages: 10 });
    expect(await c.collect()).toHaveLength(1);
    expect(c.incomplete).toEqual(["foyat"]);
  });
});
