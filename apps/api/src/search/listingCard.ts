import { type Freshness, freshnessOf } from "./freshness.ts";

// The only shape in which a listing leaves the backend. Every fact comes from the database
// (agent.md: "listing facts shown to users come from the database, never from generated text").
// Deliberately absent: seller_key (never shown, CONTRACT.md), the raw post text, embeddings.

export interface ListingCard {
  id: number;
  /** "HP EliteBook 840 G5", built from brand and model. */
  title: string;
  category: "LAPTOP" | "PHONE" | "TV";
  brand: string | null;
  model: string | null;
  /** Only what the post stated. A missing key means unknown, never a guess. */
  specs: Record<string, string | number | boolean>;
  /** Whole birr. null when the post gave no price. */
  priceEtb: number | null;
  priceNegotiable: boolean;
  /** UNKNOWN means the post did not say, not that the item is neither new nor used. */
  condition: "NEW" | "USED" | "REFURBISHED" | "UNKNOWN";
  location: string | null;
  warranty: string | null;
  /** What the seller says about the item. Kept apart from the facts above. */
  sellerClaims: unknown;
  /** Only when the channel clearly is a business. Usually null. */
  store: { id: number; name: string; url: string | null } | null;
  source: string;
  /** The original post. */
  url: string;
  /** ISO time of the post, or null. */
  postedAt: string | null;
  /** ISO time we last saw the post. */
  lastSeenAt: string;
  freshness: Freshness;
  /** 0..1 match to the question, only when a question was ranked semantically. */
  similarity: number | null;
}

/** What the search SQL returns for one listing. */
export interface ListingRow {
  id: number;
  price_etb: number | null;
  price_negotiable: boolean;
  condition: string;
  location: string | null;
  warranty: string | null;
  availability: string;
  posted_at: string | null;
  last_seen_at: string;
  seller_claims: unknown;
  category: string;
  brand: string | null;
  model: string | null;
  specs: unknown;
  store_id: number | null;
  store_name: string | null;
  store_url: string | null;
  url: string;
  source: string;
  similarity: number | null;
}

const CATEGORIES = new Set(["LAPTOP", "PHONE", "TV"]);
const CONDITIONS = new Set(["NEW", "USED", "REFURBISHED", "UNKNOWN"]);

function onlyPlainValues(value: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) out[key] = v;
  }
  return out;
}

/** The SQL gives UTC times as ISO text; this is the only place they become Dates. */
export function parseDbTime(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function toListingCard(row: ListingRow, now: Date): ListingCard {
  const postedAt = parseDbTime(row.posted_at);
  const title = [row.brand, row.model].filter(Boolean).join(" ") || `${row.category.toLowerCase()} (model not stated)`;
  const claims = row.seller_claims;

  return {
    id: row.id,
    title,
    category: (CATEGORIES.has(row.category) ? row.category : "LAPTOP") as ListingCard["category"],
    brand: row.brand,
    model: row.model,
    specs: onlyPlainValues(row.specs),
    priceEtb: row.price_etb,
    priceNegotiable: row.price_negotiable,
    condition: (CONDITIONS.has(row.condition) ? row.condition : "UNKNOWN") as ListingCard["condition"],
    location: row.location,
    warranty: row.warranty,
    sellerClaims: typeof claims === "object" && claims !== null ? claims : null,
    store: row.store_id !== null && row.store_name ? { id: row.store_id, name: row.store_name, url: row.store_url } : null,
    source: row.source,
    url: row.url,
    postedAt: postedAt ? postedAt.toISOString() : null,
    lastSeenAt: (parseDbTime(row.last_seen_at) ?? now).toISOString(),
    freshness: freshnessOf(postedAt, now),
    similarity: row.similarity === null || !Number.isFinite(row.similarity) ? null : Math.round(row.similarity * 1000) / 1000,
  };
}
