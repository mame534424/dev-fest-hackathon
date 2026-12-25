import { apiFetch } from "./api";

// The shapes GET /listings returns (see apps/api/src/search/listingCard.ts). Kept by hand: the web
// app cannot import from the API. Every fact shown to a person comes from these fields.

export type FreshnessLabel = "recent" | "confirm_price" | "possibly_outdated" | "unknown";

export interface ListingCard {
  id: number;
  title: string;
  category: "LAPTOP" | "PHONE" | "TV";
  brand?: string | null;
  model?: string | null;
  specs: Record<string, string | number | boolean>;
  priceEtb: number | null;
  priceNegotiable: boolean;
  condition: "NEW" | "USED" | "REFURBISHED" | "UNKNOWN";
  location: string | null;
  warranty: string | null;
  sellerClaims: unknown;
  store: { id: number; name: string; url: string | null } | null;
  source?: string;
  url: string;
  postedAt: string | null;
  lastSeenAt?: string;
  freshness: { label: FreshnessLabel; ageDays: number | null };
  similarity: number | null;
}

export interface SearchResponse {
  listings: ListingCard[];
  total: number;
  limit: number;
  offset: number;
  meta: {
    ranking: "semantic" | "freshness";
    rankingNote: "not_configured" | "unavailable" | "no_vectors" | null;
    conditionNotStated: number | null;
    hiddenBySpecUnknown: number;
  };
}

export interface SearchInput {
  q?: string;
  category?: string;
  budgetMax?: string;
  minRamGb?: string;
  includeUnstatedSpecs?: boolean;
  offset?: number;
  limit?: number;
}

export class SearchError extends Error {
  constructor(
    readonly kind: "login" | "rate_limited" | "invalid" | "server" | "network",
    readonly retryAfterSec?: number,
  ) {
    super(kind);
  }
}

export function toQueryString(input: SearchInput): string {
  const params = new URLSearchParams();
  if (input.q?.trim()) params.set("q", input.q.trim());
  if (input.category) params.set("category", input.category);
  if (input.budgetMax?.trim()) params.set("budget_max", input.budgetMax.trim());
  if (input.minRamGb) params.set("min_ram_gb", input.minRamGb);
  if (input.includeUnstatedSpecs) params.set("include_unstated_specs", "true");
  params.set("limit", String(input.limit ?? 10));
  params.set("offset", String(input.offset ?? 0));
  return params.toString();
}

export async function searchListings(input: SearchInput, signal?: AbortSignal): Promise<SearchResponse> {
  let res: Response;
  try {
    res = await apiFetch(`/listings?${toQueryString(input)}`, signal ? { signal } : {});
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new SearchError("network");
  }
  if (res.ok) return (await res.json()) as SearchResponse;
  const body = (await res.json().catch(() => ({}))) as { retryAfterSec?: number };
  if (res.status === 401) throw new SearchError("login");
  if (res.status === 429) throw new SearchError("rate_limited", body.retryAfterSec);
  if (res.status === 400) throw new SearchError("invalid");
  throw new SearchError("server");
}
