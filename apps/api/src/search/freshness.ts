// How old a listing is, as a label for people and a number for ranking.
// architecture.md §7: 0-7 days recent, 8-30 confirm the price, over 30 possibly outdated, no date unknown.

export type FreshnessLabel = "recent" | "confirm_price" | "possibly_outdated" | "unknown";

export interface Freshness {
  label: FreshnessLabel;
  /** Whole days since the post, or null when the post has no date. Never negative. */
  ageDays: number | null;
}

const DAY_MS = 86_400_000;
/** A listing this old (or older) gets no freshness credit when ranking. */
export const FRESHNESS_HORIZON_DAYS = 90;

export function ageInDays(postedAt: Date | null, now: Date): number | null {
  if (!postedAt || Number.isNaN(postedAt.getTime())) return null;
  // A date slightly in the future (clock differences) counts as today.
  return Math.max(0, Math.floor((now.getTime() - postedAt.getTime()) / DAY_MS));
}

export function freshnessOf(postedAt: Date | null, now: Date): Freshness {
  const ageDays = ageInDays(postedAt, now);
  if (ageDays === null) return { label: "unknown", ageDays: null };
  if (ageDays <= 7) return { label: "recent", ageDays };
  if (ageDays <= 30) return { label: "confirm_price", ageDays };
  return { label: "possibly_outdated", ageDays };
}

/** 1 for a post made today, falling in a straight line to 0 at 90 days. 0 when there is no date. */
export function freshnessScore(postedAt: Date | null, now: Date): number {
  const ageDays = ageInDays(postedAt, now);
  if (ageDays === null) return 0;
  return Math.max(0, 1 - ageDays / FRESHNESS_HORIZON_DAYS);
}
