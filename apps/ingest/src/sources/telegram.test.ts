import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseTelegramPage, SOLD_LINE, TelegramCollector } from "./telegram.ts";

const fixture = readFileSync(new URL("../../fixtures/telegram-page.html", import.meta.url), "utf8");

describe("parseTelegramPage", () => {
  const page = parseTelegramPage(fixture, "Test_Shop");

  it("reads text, link, date and seller key, and skips photo-only posts", () => {
    expect(page.posts.map((p) => p.sourceAdId)).toEqual(["101", "103"]);
    expect(page.posts[0]).toMatchObject({
      source: "telegram",
      channel: "Test_Shop",
      url: "https://t.me/Test_Shop/101",
      sellerKey: "telegram:test_shop",
      postedAt: new Date("2026-12-20T10:00:00Z"),
    });
  });
  it("keeps line breaks and does not repeat the text of album posts", () => {
    expect(page.posts[0]?.text).toBe("HP EliteBook 840 G5\n16GB RAM, 256GB SSD\nPrice 45,000 birr\n@test_seller");
  });
  it("ignores the quoted post in a reply", () => {
    expect(page.posts[1]?.text).toBe("ተሽጧል SOLD");
  });
  it("reports the oldest post for paging, and nothing for an empty page", () => {
    expect(page).toMatchObject({ oldestId: 101, oldestDate: new Date("2026-12-20T10:00:00Z") });
    expect(parseTelegramPage("<html></html>", "x_shop")).toEqual({ posts: [], oldestId: null, oldestDate: null, soldIds: [] });
  });
});

const now = new Date("2026-12-24T00:00:00Z");
const post = (channel: string, id: number, daysAgo: number) => `
  <div class="tgme_widget_message" data-post="${channel}/${id}"><div class="tgme_widget_message_text js-message_text">Laptop ${id}</div>
  <a class="tgme_widget_message_date"><time datetime="${new Date(now.getTime() - daysAgo * 86_400_000).toISOString()}"></time></a></div>`;

function setup(responses: Record<string, string | number | (() => Response)>, options: Partial<{ lookbackDays: number; maxPages: number; channels: string[] }> = {}) {
  const requested: string[] = [];
  const waits: number[] = [];
  const logs: string[] = [];
  const collector = new TelegramCollector({
    channels: ["shop_a"], lookbackDays: 30, maxPages: 10, delayMs: 4000, fetchAttempts: 3, secondTryMs: 30_000, maxWaitMs: 60_000, ...options,
    now: () => now,
    sleep: async (ms) => void waits.push(ms),
    log: (m) => logs.push(m),
    fetch: (async (url: string) => {
      const key = url.replace("https://t.me/s/", "");
      requested.push(key);
      const r = responses[key] ?? "";
      if (typeof r === "function") return r();
      return typeof r === "number" ? new Response("", { status: r }) : new Response(r);
    }) as typeof fetch,
  });
  return { collector, requested, waits, logs };
}
const ids = async (c: TelegramCollector) => (await c.collect()).map((p) => Number(p.sourceAdId)).sort((a, b) => a - b);

describe("TelegramCollector", () => {
  it("marks the advert a short sold reply answers, also on an older page", async () => {
    const reply = (id: number, to: number, text: string) => post("shop_a", id, 1)
      .replace('<div class="tgme_widget_message_text', `<a class="tgme_widget_message_reply" href="https://t.me/shop_a/${to}"></a>$&`)
      .replace(`Laptop ${id}`, text);
    const t = setup({
      shop_a: reply(33, 21, "ተሽጣል") + reply(32, 22, "SOLD, but a new Galaxy A55 is here for 49,000 birr") + reply(31, 23, "thanks"),
      "shop_a?before=31": post("shop_a", 23, 2) + post("shop_a", 22, 2) + post("shop_a", 21, 2) + post("shop_a", 20, 40),
    });
    const texts = Object.fromEntries((await t.collector.collect()).map((p) => [p.sourceAdId, p.text]));
    expect(texts["21"]).toBe(`Laptop 21\n${SOLD_LINE}`);
    expect([texts["22"], texts["23"]]).toEqual(["Laptop 22", "Laptop 23"]);
  });
  it("pages back until the look-back limit, waiting between requests", async () => {
    const t = setup({
      shop_a: post("shop_a", 30, 1) + post("shop_a", 31, 0),
      "shop_a?before=30": post("shop_a", 20, 40) + post("shop_a", 21, 10),
      "shop_a?before=20": post("shop_a", 10, 60),
    });
    expect(await ids(t.collector)).toEqual([21, 30, 31]);
    expect(t.requested).toEqual(["shop_a", "shop_a?before=30"]);
    expect(t.waits).toEqual([4000]);
  });
  it("a longer look-back reads further", async () => {
    const t = setup(
      { shop_a: post("shop_a", 30, 1), "shop_a?before=30": post("shop_a", 20, 40), "shop_a?before=20": "" },
      { lookbackDays: 90 },
    );
    expect(await ids(t.collector)).toEqual([20, 30]);
  });
  it("stops at the page cap and says so", async () => {
    const t = setup({ shop_a: post("shop_a", 30, 1), "shop_a?before=30": post("shop_a", 20, 2) }, { maxPages: 2 });
    expect(await ids(t.collector)).toEqual([20, 30]);
    expect(t.logs.join()).toContain("maxPagesPerChannel");
  });
  it("stops when the site keeps returning the same page", async () => {
    const same = post("shop_a", 30, 1);
    const t = setup({ shop_a: same, "shop_a?before=30": same });
    expect(await ids(t.collector)).toEqual([30]);
    expect(t.requested).toHaveLength(2);
  });
  it("one failing channel does not stop the next, and earlier pages are kept", async () => {
    const t = setup(
      { shop_a: post("shop_a", 30, 1), "shop_a?before=30": 503, shop_b: 404, shop_c: post("shop_c", 5, 1), "shop_c?before=5": "" },
      { channels: ["shop_a", "shop_b", "shop_c"] },
    );
    expect(await ids(t.collector)).toEqual([5, 30]);
    expect(t.requested.filter((r) => r === "shop_a?before=30")).toHaveLength(6); // three tries, then three more after the other channels
    expect(t.requested.filter((r) => r === "shop_b")).toHaveLength(1); // a missing channel is not tried again
    expect(t.collector.incomplete).toEqual(["shop_a", "shop_b"]);
    expect(t.logs.join()).toContain("shop_a: 1 posts from the last 30 days, newest post 2026-12-23 (incomplete: HTTP 503)");
  });
  it("reports a channel without a public preview", async () => {
    const t = setup({
      shop_a: () => Object.defineProperty(new Response("<html></html>"), "url", { value: "https://t.me/shop_a" }),
    });
    expect(await ids(t.collector)).toEqual([]);
    expect(t.logs.join()).toContain("no public web preview");
  });
  it("logs the newest post date, so a dead channel is easy to spot", async () => {
    const t = setup({ shop_a: post("shop_a", 30, 400) });
    expect(await ids(t.collector)).toEqual([]);
    expect(t.logs.join()).toContain("0 posts from the last 30 days, newest post 2025-11-19");
  });

  /** Answers in turn, then keeps giving the last one. */
  const inTurn = (...answers: (() => Response)[]) => () => (answers.length > 1 ? answers.shift()! : answers[0]!)();
  const ok = (html: string) => () => new Response(html);
  const status = (code: number, headers?: Record<string, string>) => () => new Response("", { status: code, headers });
  const networkError = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }); };

  it("tries a page again after network and server errors, waiting longer each time", async () => {
    const t = setup({ shop_a: inTurn(networkError, status(502), ok(post("shop_a", 1, 1))) });
    expect(await ids(t.collector)).toEqual([1]);
    expect(t.waits).toEqual([4000, 8000]);
    expect(t.collector.incomplete).toEqual([]);
  });

  it("waits as long as a 429 asks, and leaves the channel for the next run when that is too long", async () => {
    const t = setup({ shop_a: inTurn(status(429, { "retry-after": "45" }), ok(post("shop_a", 1, 1))) });
    expect(await ids(t.collector)).toEqual([1]);
    expect(t.waits).toEqual([45_000]);

    const long = setup({ shop_a: status(429, { "retry-after": "3600" }) });
    expect(await ids(long.collector)).toEqual([]);
    expect(long.requested).toHaveLength(1);
    expect(long.logs.join()).toContain("asked to wait 3600 s");
  });

  it("gives a failed channel a second try after the others, from the page where it stopped", async () => {
    const t = setup(
      {
        shop_a: post("shop_a", 30, 1),
        "shop_a?before=30": inTurn(networkError, networkError, networkError, ok(post("shop_a", 20, 2))),
        shop_b: post("shop_b", 1, 1),
      },
      { channels: ["shop_a", "shop_b"] },
    );
    expect(await ids(t.collector)).toEqual([1, 20, 30]);
    expect(t.requested.filter((r) => r === "shop_a")).toHaveLength(1);
    expect(t.requested.indexOf("shop_b")).toBeLessThan(t.requested.lastIndexOf("shop_a?before=30"));
    expect(t.waits).toContain(30_000);
    expect(t.logs.join()).toContain("UND_ERR_CONNECT_TIMEOUT");
    expect(t.collector.incomplete).toEqual([]);
  });
});
