import { z } from "zod";

// The one description of "what a person can ask for". The HTTP route (GET /listings) and, later,
// the chat's search_listings tool both parse their input with this schema, so they cannot drift.
// Every field except the paging and the free-text query is a HARD constraint: it is applied in SQL
// and nothing (ranking, the model) can loosen it.

export const CATEGORIES = ["LAPTOP", "PHONE", "TV"] as const;
/** UNKNOWN is not a choice a person can ask for: it means "the post did not say". */
export const CONDITIONS = ["NEW", "USED", "REFURBISHED"] as const;

export const MAX_LIMIT = 50;
export const DEFAULT_LIMIT = 20;

const upper = (value: unknown) => (typeof value === "string" ? value.trim().toUpperCase() : value);

/** "new,used" or ["new", "used"] or "new" -> ["NEW", "USED"]. */
const upperList = (value: unknown) => {
  const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : value;
  return Array.isArray(items) ? items.map(upper).filter((v) => v !== "") : items;
};

export const searchFiltersSchema = z
  .object({
    category: z.preprocess(upper, z.enum(CATEGORIES)).optional(),
    /** Whole Ethiopian birr. */
    budget_min: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
    budget_max: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
    condition: z.preprocess(upperList, z.array(z.enum(CONDITIONS)).min(1).max(CONDITIONS.length)).optional(),
    min_ram_gb: z.coerce.number().min(0).max(4096).optional(),
    min_storage_gb: z.coerce.number().min(0).max(100_000).optional(),
    brand: z.string().trim().min(1).max(40).optional(),
    /** Free text such as "laptop for graphic design". Ranks the results; never removes any. */
    query: z.string().trim().min(1).max(300).optional(),
    /**
     * Only a person's explicit choice may set this (after being told how many listings are hidden):
     * it lets listings that do not state RAM or storage through the min_ram_gb / min_storage_gb filters.
     */
    include_unstated_specs: z.union([z.boolean(), z.stringbool()]).default(false),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    offset: z.coerce.number().int().min(0).max(1000).default(0),
  })
  .refine((f) => f.budget_min === undefined || f.budget_max === undefined || f.budget_min <= f.budget_max, {
    path: ["budget_min"],
    message: "must not be larger than budget_max",
  });

export type SearchFilters = z.infer<typeof searchFiltersSchema>;

/** Query-string input: `q` is the short public name of `query`; empty values count as absent. */
export function parseListingsQuery(raw: Record<string, unknown>) {
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === "" || value === undefined) continue;
    input[key === "q" ? "query" : key] = value;
  }
  return searchFiltersSchema.safeParse(input);
}
