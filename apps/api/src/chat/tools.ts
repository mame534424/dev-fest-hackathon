import { z } from "zod";
import type { ToolDeclaration } from "../ai/types.ts";
import { hasEthiopicScript } from "../prompts/chat.ts";
import { type SearchFilters, searchFiltersSchema } from "../search/filters.ts";
import type { ListingCard } from "../search/listingCard.ts";
import type { SearchResult } from "../search/searchListings.ts";

// The four tools the chat model can call, what their arguments look like, and how results are
// shown to the model. The model never sees seller identities: results are built from ListingCard,
// which has none.

export const MAX_PICKS = 5;
/** How many search results the model gets to choose its picks from. */
export const RESULTS_FOR_MODEL = 8;

export const searchListingsArgs = z.object({
  category: z.enum(["laptop", "phone", "tv"]).optional().describe("Kind of item. Leave out to search every kind."),
  budget_max: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("The budget the user named, in birr, as the highest price. '90k' and 'around 90k' both mean 90000. Never higher than what they said."),
  budget_min: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Only when the user explicitly asks for a lowest price. Never set it yourself."),
  condition: z
    .array(z.enum(["new", "used", "refurbished"]))
    .min(1)
    .optional()
    .describe("Only if the user insists. Listings that do not state a condition are still included."),
  min_ram_gb: z.number().min(0).optional().describe("Least RAM in GB the user accepts."),
  min_storage_gb: z.number().min(0).optional().describe("Least storage in GB the user accepts. 1 TB = 1024."),
  brand: z
    .string()
    .min(1)
    .max(40)
    // Listings store brands in Latin letters; "ሌኖቮ" would silently match nothing.
    .refine((b) => !hasEthiopicScript(b), "Write the brand in Latin letters as the listings do, e.g. 'Lenovo' for ሌኖቮ, 'HP' for ኤችፒ.")
    .optional()
    .describe("Only if the user asked for one brand, in Latin letters, e.g. 'HP' or 'Lenovo' (also when they wrote it in Amharic)."),
  query: z
    .string()
    .min(1)
    .max(300)
    .optional()
    .describe("What the user wants it for, in their words, e.g. 'programming and graphic design'. Orders the results; does not remove any."),
  include_unstated_specs: z
    .boolean()
    .optional()
    .describe("Set true ONLY after the user agreed to also see listings that do not state their RAM or storage."),
  offset: z.number().int().min(0).max(40).optional().describe("For 'show more' of the same search: how many results to skip."),
});

export const getListingArgs = z.object({
  listing_id: z.number().int().positive().describe("The id of a listing from an earlier search or card in this conversation."),
});

export const MIN_COMPARE = 2;
export const MAX_COMPARE = 5;

export const compareListingsArgs = z.object({
  listing_ids: z
    .array(z.number().int().positive())
    .min(MIN_COMPARE, `Compare at least ${MIN_COMPARE} listings.`)
    .max(MAX_COMPARE, `Compare at most ${MAX_COMPARE} listings.`)
    .refine((ids) => new Set(ids).size === ids.length, "Each listing only once.")
    .describe(`Ids of ${MIN_COMPARE} to ${MAX_COMPARE} listings from earlier cards or results in this conversation.`),
});

export const presentListingsArgs = z.object({
  message: z
    .string()
    .min(1)
    .max(2000)
    .describe("Your reply to the user, in the language of their last message. Do not repeat prices or specs: the cards show them."),
  picks: z
    .array(
      z.object({
        listing_id: z.number().int().positive(),
        reason: z.string().min(1).max(300).describe("One short sentence: why it fits this user, using only facts from the results."),
      }),
    )
    .describe(`The best listings from this conversation's results, best first, at most ${MAX_PICKS}. Empty when none fits.`),
});

export const TOOLS: ToolDeclaration[] = [
  {
    name: "search_listings",
    description:
      "Search real electronics listings collected from Ethiopian shop channels. Filters are hard limits; `query` only orders the results. Returns the best matches and counts.",
    parameters: searchListingsArgs,
  },
  {
    name: "get_listing",
    description: "Full details of one listing that was already returned in this conversation.",
    parameters: getListingArgs,
  },
  {
    name: "compare_listings",
    description: `Side-by-side facts of ${MIN_COMPARE} to ${MAX_COMPARE} listings already returned in this conversation, with what each advert does not state.`,
    parameters: compareListingsArgs,
  },
  {
    name: "present_listings",
    description: "Finish your reply: your message plus up to 5 listings to show as cards. Call it once, last.",
    parameters: presentListingsArgs,
  },
];

export type ToolName = "search_listings" | "get_listing" | "compare_listings" | "present_listings";

/** Gemini may send null for an optional field. Treat it as "not given". */
export function dropNulls(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null && v !== undefined));
}

/** Tool arguments to the search's own filters, through the same schema the HTTP route uses. */
export function toSearchFilters(args: z.infer<typeof searchListingsArgs>) {
  return searchFiltersSchema.safeParse({ ...args, limit: RESULTS_FOR_MODEL, offset: args.offset ?? 0 });
}

/** Zod issues as short lines the model can act on. */
export function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(arguments)"}: ${issue.message}`);
}

// --- What the model sees ------------------------------------------------------------------------

/** Only the fields that help choose; unknown values are left out instead of guessed. */
export function listingForModel(card: ListingCard): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: card.id,
    title: card.title,
    category: card.category.toLowerCase(),
    price_etb: card.priceEtb ?? "not stated",
    condition: card.condition === "UNKNOWN" ? "not stated" : card.condition.toLowerCase(),
    specs: card.specs,
    posted_days_ago: card.freshness.ageDays ?? "unknown",
    freshness: card.freshness.label,
  };
  if (card.priceNegotiable) out["price_negotiable"] = true;
  if (card.location) out["location"] = card.location;
  if (card.warranty) out["warranty"] = card.warranty;
  if (card.store) out["store"] = card.store.name;
  if (card.sellerClaims) out["seller_says"] = card.sellerClaims;
  if (card.similarity !== null) out["match"] = card.similarity;
  return out;
}

/** The specs a full advert of each kind states (same list as extraction, apps/ingest/src/extract.ts). */
const KEY_SPECS: Record<ListingCard["category"], string[]> = {
  LAPTOP: ["cpu", "ram_gb", "storage_gb", "gpu", "screen_in"],
  PHONE: ["ram_gb", "storage_gb", "camera_mp", "battery_mah"],
  TV: ["screen_in", "resolution", "smart"],
};
/** Every spec name above, to tell specs apart from other gaps (price, condition, date). */
export const KEY_SPEC_NAMES: Record<string, true> = Object.fromEntries(Object.values(KEY_SPECS).flat().map((k) => [k, true]));

/** What the advert does not state: the model must call these unknown, not guess them. */
export function notStated(card: ListingCard): string[] {
  const missing: string[] = [];
  if (card.priceEtb === null) missing.push("price_etb");
  if (card.condition === "UNKNOWN") missing.push("condition");
  for (const key of KEY_SPECS[card.category]) if (!(key in card.specs)) missing.push(key);
  if (card.freshness.ageDays === null) missing.push("posted_date");
  return missing;
}

export function searchResultForModel(result: SearchResult, filters: SearchFilters): Record<string, unknown> {
  const out: Record<string, unknown> = {
    total_matching: result.total,
    showing: result.listings.length,
    order: result.meta.ranking === "semantic" ? "best match to query first" : "newest first",
    listings: result.listings.map(listingForModel),
  };
  if (result.meta.rankingNote) out["note"] = `The query could not be used (${result.meta.rankingNote}); results are newest first.`;
  if (result.meta.hiddenBySpecUnknown > 0) {
    out["hidden_because_spec_not_stated"] = result.meta.hiddenBySpecUnknown;
  }
  if (result.meta.conditionNotStated !== null) out["condition_not_stated"] = result.meta.conditionNotStated;
  if (result.total === 0) {
    out["advice"] =
      "Nothing matches. Tell the user which limit is the problem and ask whether to change it. Do not search again with looser limits in this reply.";
  }
  if (result.total > filters.offset + result.listings.length) out["more_available"] = true;
  return out;
}
