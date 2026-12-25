import { readFileSync } from "node:fs";
import { z } from "zod";
import { ConfigError } from "./config.ts";
import { categorySchema } from "./contract.ts";

// What to scrape and how often. Lives in ingest.config.json, which is committed: no secrets there.
// Secrets and connection strings stay in .env (config.ts).

const channelSchema = z.strictObject({
  // Accepts "name", "@name" or "https://t.me/name".
  username: z
    .string()
    .transform((v) => v.trim().replace(/^(?:https?:\/\/)?t\.me\/(?:s\/)?/i, "").replace(/^@/, "").replace(/\/$/, ""))
    .refine((v) => /^[A-Za-z]\w{3,31}$/.test(v), "must be a public Telegram channel name"),
  // Set only when the channel clearly is a business. Null means no store is created (CONTRACT.md).
  storeName: z.string().trim().min(1).nullable().default(null),
});
export type ChannelSetting = z.output<typeof channelSchema>;

const settingsSchema = z.strictObject({
  scrapeEveryHours: z.number().min(0.25).max(168),
  lookbackDays: z.number().int().min(1).max(3650),
  // Safety cap. Paging normally stops at lookbackDays; a page holds about 20 posts.
  maxPagesPerChannel: z.number().int().min(1).max(500).default(50),
  categories: z.array(categorySchema).min(1),
  // Posts sent to Gemini in one request. Above 1, a result that fails its checks is asked for again alone.
  postsPerRequest: z.number().int().min(1).max(10).default(1),
  // What a run does by itself when something fails.
  retry: z
    .strictObject({
      // Passes over posts and listings that failed, the first pass included.
      rounds: z.number().int().min(1).max(10).default(3),
      // Wait before the second pass or the second try of a channel. Doubles each time, up to maxWaitSeconds.
      firstWaitSeconds: z.number().min(0).default(30),
      maxWaitSeconds: z.number().min(0).default(300),
      // A pass ends early after this many failures in a row: the service is down, not the post.
      endRoundAfterFailures: z.number().int().min(1).default(3),
      // Tries for one Telegram page.
      fetchAttempts: z.number().int().min(1).max(10).default(4),
      // Waits in a row for Gemini's per-minute limit before the quota counts as used up.
      quotaWaits: z.number().int().min(0).max(60).default(5),
      // How long a key rests after hitting its daily limit.
      dailyQuotaRestMinutes: z.number().min(1).default(60),
      databaseAttempts: z.number().int().min(1).max(20).default(5),
      databaseFirstWaitSeconds: z.number().min(0).default(2),
    })
    .prefault({}),
  // Websites. Leave one out to stop reading it.
  sites: z
    .strictObject({
      // Newest adverts of each category (laptops, phones) looked at in one run. Each new one is a page to read and a post for Gemini.
      addiyon: z.strictObject({ maxListings: z.number().int().min(1).max(1000).default(200) }).optional(),
      // The shop's own Telegram channel, so that a laptop on both is one listing. Null if it has none.
      dagicomputers: z.strictObject({ telegramChannel: channelSchema.shape.username.nullable().default(null) }).optional(),
      foyat: z.strictObject({ maxPages: z.number().int().min(1).max(50).default(10) }).optional(),
    })
    .prefault({}),
  telegram: z.strictObject({
    channels: z
      .array(channelSchema)
      .min(1)
      .refine(
        (list) => new Set(list.map((c) => c.username.toLowerCase())).size === list.length,
        "lists the same channel twice",
      ),
  }),
});
export type Settings = z.output<typeof settingsSchema>;

export function parseSettings(input: unknown): Settings {
  const result = settingsSchema.safeParse(input);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `  - ${i.path.join(".") || "(file)"}: ${i.message}`).join("\n");
    throw new ConfigError(`Invalid ingest.config.json:\n${problems}`);
  }
  return result.data;
}

export function loadSettings(path: URL | string = new URL("../ingest.config.json", import.meta.url)): Settings {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ConfigError(`Cannot read ingest.config.json: ${(err as Error).message}`);
  }
  return parseSettings(json);
}
