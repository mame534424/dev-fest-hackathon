import { apiFetch } from "./api";

// The shapes GET /listings returns (see apps/api/src/search/listingCard.ts). Kept by hand: the web
// app cannot import from the API. Every fact shown to a person comes from these fields.

export type FreshnessLabel = "recent" | "confirm_price" | "possibly_outdated" | "unknown";

export interface ListingCard {
  id: number;
  title: string;
  category: "LAPTOP" | "PHONE" | "TV";
  specs: Record<string, string | number | boolean>;
  priceEtb: number | null;
  priceNegotiable: boolean;
  condition: "NEW" | "USED" | "REFURBISHED" | "UNKNOWN";
  location: string | null;
  warranty: string | null;
  sellerClaims: unknown;
  store: { id: number; name: string; url: string | null } | null;
  url: string;
  postedAt: string | null;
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
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

export async function searchListings(input: SearchInput, signal?: AbortSignal): Promise<SearchResponse> {
  const params = new URLSearchParams();
  if (input.q?.trim()) params.set("q", input.q.trim());
  if (input.category) params.set("category", input.category);
  if (input.budgetMax?.trim()) params.set("budget_max", input.budgetMax.trim());
  if (input.minRamGb) params.set("min_ram_gb", input.minRamGb);
  if (input.includeUnstatedSpecs) params.set("include_unstated_specs", "true");
  params.set("limit", String(input.limit ?? 10));
  params.set("offset", String(input.offset ?? 0));

  let res: Response;
  try {
    res = await apiFetch(`/listings?${params}`, signal ? { signal } : {});
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new SearchError("network", "Cannot reach the server. Try again in a moment.");
  }

  if (res.ok) return (await res.json()) as SearchResponse;
  const body = (await res.json().catch(() => ({}))) as { error?: string; retryAfterSec?: number; issues?: { field: string; message: string }[] };
  if (res.status === 401) throw new SearchError("login", "Asking a question needs your Telegram login. Open this app from Telegram.");
  if (res.status === 429) throw new SearchError("rate_limited", "Too many questions. Wait a moment.", body.retryAfterSec);
  if (res.status === 400) throw new SearchError("invalid", body.issues?.map((i) => `${i.field}: ${i.message}`).join("; ") ?? "Invalid search.");
  throw new SearchError("server", "The search failed. Try again.");
}

// --- Text for people ---

export function formatPrice(card: Pick<ListingCard, "priceEtb" | "priceNegotiable">): string {
  if (card.priceEtb === null) return card.priceNegotiable ? "Price negotiable (not stated)" : "Price not stated";
  const amount = `${card.priceEtb.toLocaleString("en-US")} ETB`;
  return card.priceNegotiable ? `${amount} (negotiable)` : amount;
}

export function describeAge(card: Pick<ListingCard, "freshness">): string {
  const { label, ageDays } = card.freshness;
  if (ageDays === null) return "Post date unknown";
  const when = ageDays === 0 ? "today" : ageDays === 1 ? "1 day ago" : `${ageDays} days ago`;
  const advice = { recent: "recent", confirm_price: "confirm the price", possibly_outdated: "possibly outdated", unknown: "" }[label];
  return advice ? `Posted ${when} · ${advice}` : `Posted ${when}`;
}

export function describeCondition(condition: ListingCard["condition"]): string {
  return condition === "UNKNOWN" ? "Condition not stated" : condition.charAt(0) + condition.slice(1).toLowerCase();
}

/** The specs a person cares about, in order, only the ones the post stated. */
export function specLine(specs: ListingCard["specs"]): string {
  const parts: string[] = [];
  if (specs["cpu"] !== undefined) parts.push(String(specs["cpu"]));
  if (typeof specs["ram_gb"] === "number") parts.push(`${specs["ram_gb"]} GB RAM`);
  if (typeof specs["storage_gb"] === "number") parts.push(`${specs["storage_gb"]} GB storage`);
  if (specs["gpu"] !== undefined) parts.push(String(specs["gpu"]));
  if (typeof specs["screen_in"] === "number") parts.push(`${specs["screen_in"]}" screen`);
  return parts.join(" · ");
}

export function rankingNoteText(note: NonNullable<SearchResponse["meta"]["rankingNote"]>): string {
  return {
    not_configured: "Your question could not be used because AI search is not set up here. Showing the newest posts.",
    unavailable: "Your question could not be used right now (AI is busy or out of quota). Showing the newest posts.",
    no_vectors: "None of these listings has been indexed for question matching yet. Showing the newest posts.",
  }[note];
}

/** Only web links open; the original post is the only link we show. */
export const isSafeLink = (url: string) => /^https?:\/\//i.test(url);
