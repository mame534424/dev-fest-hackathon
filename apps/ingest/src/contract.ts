import { z } from "zod";

// What the ingestion side hands to the database. Mirrors apps/api/prisma/schema.prisma and
// CONTRACT.md. If a column is needed, ask the backend owner to add it; do not change the schema here.

export const categorySchema = z.enum(["LAPTOP", "PHONE", "TV"]);
export const conditionSchema = z.enum(["NEW", "USED", "REFURBISHED", "UNKNOWN"]);

/** What a collector returns for one post. Contacts are removed afterwards by redact(). */
export const collectedPostSchema = z.object({
  source: z.string().regex(/^[a-z][a-z0-9_]*$/), // "telegram", "jiji"
  channel: z.string().nullable(), // Telegram channel username, else null
  url: z.url(),
  text: z.string(),
  postedAt: z.date().nullable(),
  sellerKey: z.string().min(1).nullable(), // see sellerKey.ts
  sourceAdId: z.string().nullable(),
});
export type CollectedPost = z.infer<typeof collectedPostSchema>;

// Hard limits; wider than any real listing but they catch obvious extraction mistakes.
export const PLAUSIBLE = {
  priceEtb: {
    LAPTOP: { min: 5_000, max: 1_500_000 },
    PHONE: { min: 500, max: 600_000 },
    TV: { min: 3_000, max: 2_000_000 },
  },
  ramGb: { LAPTOP: { min: 2, max: 128 }, PHONE: { min: 0.5, max: 32 } },
} as const;

/** One item extracted from a post. Unknown values are null, never guessed. */
export const extractedItemSchema = z.object({
  category: categorySchema,
  brand: z.string().nullable(),
  model: z.string().nullable(),
  specs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  condition: conditionSchema,
  priceEtb: z.number().int().positive().nullable(),
  priceNegotiable: z.boolean(),
  location: z.string().nullable(),
  warranty: z.string().nullable(),
  sold: z.boolean(), // true only if the post itself says sold
  sellerClaims: z.array(z.string()).nullable().default(null), // "battery 90%"; kept apart from facts
});
export type ExtractedItem = z.infer<typeof extractedItemSchema>;

export const extractionResultSchema = z.object({
  is_listing: z.boolean(),
  items: z.array(extractedItemSchema),
});
export type ExtractionResult = z.infer<typeof extractionResultSchema>;

/** Source adapters implement this. One adapter per source; one failing source never stops the run. */
export interface Collector {
  readonly source: string;
  /** After collect(): what could not be read completely, for example channel names. */
  readonly incomplete?: readonly string[];
  collect(): Promise<CollectedPost[]>;
}
