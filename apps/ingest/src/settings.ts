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
