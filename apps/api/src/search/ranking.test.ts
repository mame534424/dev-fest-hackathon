import { describe, expect, it } from "vitest";
import { rankCandidates } from "./ranking.ts";

const NOW = new Date("2026-12-25T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const row = (id: number, similarity: number | null, age: number | null) => ({
  id,
  similarity,
  postedAt: age === null ? null : daysAgo(age),
});
const order = (rows: ReturnType<typeof rankCandidates>) => rows.map((r) => r.id);

describe("rankCandidates", () => {
  it("puts the best match first when the posts are equally fresh", () => {
    const ranked = rankCandidates([row(1, 0.61, 5), row(2, 0.64, 5), row(3, 0.62, 5)], NOW);
    expect(order(ranked)).toEqual([2, 3, 1]);
  });

  it("lets relevance beat freshness even when similarities are only hundredths apart", () => {
    // Raw, 0.8 * 0.02 = 0.016 could never outweigh 0.2 * 0.5 = 0.1. Stretched across the candidates it does.
    const ranked = rankCandidates([row(1, 0.64, 50), row(2, 0.62, 5)], NOW);
    expect(order(ranked)).toEqual([1, 2]);
  });

  it("lets freshness break a near tie in relevance", () => {
    const ranked = rankCandidates([row(1, 0.7, 60), row(2, 0.7, 2), row(3, 0.5, 2)], NOW);
    expect(order(ranked)).toEqual([2, 1, 3]);
  });

  it("scores 0.8 * relevance + 0.2 * freshness", () => {
    const [best, weakest] = rankCandidates([row(1, 0.9, 0), row(2, 0.5, 45)], NOW);
    expect(best?.score).toBeCloseTo(0.8 * 1 + 0.2 * 1, 6);
    expect(weakest?.score).toBeCloseTo(0.8 * 0 + 0.2 * 0.5, 6);
  });

  it("puts listings without a vector after every embedded one, even when they are fresher", () => {
    const ranked = rankCandidates([row(1, null, 0), row(2, 0.4, 80), row(3, 0.9, 80), row(4, null, 30)], NOW);
    // Embedded first (3 is the better match), then the unembedded ones newest first. Nothing is dropped.
    expect(order(ranked)).toEqual([3, 2, 1, 4]);
  });

  it("falls back to freshness alone when no listing has a vector", () => {
    const ranked = rankCandidates([row(1, null, 30), row(2, null, 2), row(3, null, null)], NOW);
    expect(order(ranked)).toEqual([2, 1, 3]);
  });

  it("gives a single candidate full relevance", () => {
    expect(rankCandidates([row(1, 0.3, 0)], NOW)[0]?.score).toBeCloseTo(1, 6);
  });

  it("breaks exact ties by newer post, then higher id", () => {
    const ranked = rankCandidates([row(1, 0.5, 10), row(2, 0.5, 10), row(3, 0.5, 10)], NOW);
    expect(order(ranked)).toEqual([3, 2, 1]);
  });

  it("returns an empty list for no candidates and does not change the input", () => {
    expect(rankCandidates([], NOW)).toEqual([]);
    const input = [row(1, 0.1, 5), row(2, 0.9, 5)];
    rankCandidates(input, NOW);
    expect(input.map((r) => r.id)).toEqual([1, 2]);
  });
});
