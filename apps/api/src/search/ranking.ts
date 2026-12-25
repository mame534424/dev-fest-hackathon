import { freshnessScore } from "./freshness.ts";

// Orders listings that ALREADY passed every filter. Ranking can only reorder; it never removes a row.

/** Share of the score that comes from how well the listing matches the question. */
export const SIMILARITY_WEIGHT = 0.8;
export const FRESHNESS_WEIGHT = 0.2;

export interface Rankable {
  id: number;
  /** 0..1 cosine similarity to the question; null when the listing has no usable vector. */
  similarity: number | null;
  postedAt: Date | null;
}

/**
 * Listings with a usable vector come first, by score = 0.8 * relevance + 0.2 * freshness.
 * Listings without one come after all of them, newest first (implementation_plan.md, Task 8).
 *
 * Raw similarities of real listings sit within a few hundredths of each other, so used as they are
 * the 20% freshness share would decide the order. Relevance is therefore stretched to 0..1 across
 * the candidates (best match 1, weakest 0) before blending.
 */
export function rankCandidates<T extends Rankable>(rows: readonly T[], now: Date): (T & { score: number })[] {
  const sims = rows.map((r) => r.similarity).filter((s): s is number => s !== null);
  const min = sims.length > 0 ? Math.min(...sims) : 0;
  const max = sims.length > 0 ? Math.max(...sims) : 0;

  const relevance = (similarity: number): number => (max > min ? (similarity - min) / (max - min) : 1);

  return rows
    .map((row) => ({
      ...row,
      score:
        row.similarity === null
          ? FRESHNESS_WEIGHT * freshnessScore(row.postedAt, now) - 1 // always below any embedded listing (>= 0)
          : SIMILARITY_WEIGHT * relevance(row.similarity) + FRESHNESS_WEIGHT * freshnessScore(row.postedAt, now),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0) ||
        b.id - a.id,
    );
}
