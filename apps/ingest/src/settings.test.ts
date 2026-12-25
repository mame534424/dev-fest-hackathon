import { describe, expect, it } from "vitest";
import { loadSettings, parseSettings } from "./settings.ts";

const base = {
  scrapeEveryHours: 6,
  lookbackDays: 30,
  categories: ["LAPTOP"],
  telegram: { channels: [{ username: "some_shop" }] },
};
const withChannels = (...names: string[]) => ({ ...base, telegram: { channels: names.map((username) => ({ username })) } });

describe("settings", () => {
  it("the committed ingest.config.json is valid", () => {
    expect(loadSettings().telegram.channels.length).toBeGreaterThan(0);
  });
  it("accepts a channel as a name, a handle or a link", () => {
    const parsed = parseSettings(withChannels("shop_one", "@shop_two", "https://t.me/shop_three", "t.me/s/shop_four/"));
    expect(parsed.telegram.channels.map((c) => c.username)).toEqual(["shop_one", "shop_two", "shop_three", "shop_four"]);
    expect(parsed.telegram.channels[0]?.storeName).toBeNull();
  });
  it("rejects private invite links, repeated channels and an empty list", () => {
    expect(() => parseSettings(withChannels("https://t.me/+AbCdEf"))).toThrow(/public Telegram channel/);
    expect(() => parseSettings(withChannels("Shop_One", "shop_one"))).toThrow(/twice/);
    expect(() => parseSettings(withChannels())).toThrow();
  });
  it("rejects bad intervals, look-back and misspelled settings", () => {
    expect(() => parseSettings({ ...base, scrapeEveryHours: 0 })).toThrow(/scrapeEveryHours/);
    expect(() => parseSettings({ ...base, lookbackDays: 0 })).toThrow(/lookbackDays/);
    expect(() => parseSettings({ ...base, lookBackDays: 3 })).toThrow(/lookBackDays/);
  });
  it("sends one post per request unless told otherwise", () => {
    expect(parseSettings(base).postsPerRequest).toBe(1);
    expect(() => parseSettings({ ...base, postsPerRequest: 50 })).toThrow(/postsPerRequest/);
  });
  it("fills in the retry settings, and rejects bad ones", () => {
    expect(parseSettings(base).retry).toMatchObject({ rounds: 3, fetchAttempts: 4, databaseAttempts: 5 });
    expect(parseSettings({ ...base, retry: { rounds: 5 } }).retry).toMatchObject({ rounds: 5, firstWaitSeconds: 30 });
    expect(() => parseSettings({ ...base, retry: { rounds: 0 } })).toThrow(/rounds/);
  });
});
