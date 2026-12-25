import { describe, expect, it } from "vitest";
import { ageInDays, freshnessOf, freshnessScore } from "./freshness.ts";

const NOW = new Date("2026-12-25T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe("freshnessOf: label boundaries", () => {
  it.each([
    [0, "recent"],
    [7, "recent"],
    [8, "confirm_price"],
    [30, "confirm_price"],
    [31, "possibly_outdated"],
    [400, "possibly_outdated"],
  ])("%i days old is %s", (days, label) => {
    expect(freshnessOf(daysAgo(days), NOW)).toEqual({ label, ageDays: days });
  });

  it("says unknown when the post has no date", () => {
    expect(freshnessOf(null, NOW)).toEqual({ label: "unknown", ageDays: null });
  });

  it("counts a date in the future (clock differences) as today, never a negative age", () => {
    expect(freshnessOf(new Date(NOW.getTime() + 3 * 3_600_000), NOW)).toEqual({ label: "recent", ageDays: 0 });
  });

  it("counts whole days, so 7 days and 23 hours is still day 7", () => {
    expect(ageInDays(new Date(NOW.getTime() - (7 * 24 + 23) * 3_600_000), NOW)).toBe(7);
  });

  it("treats an invalid date like no date", () => {
    expect(freshnessOf(new Date("not a date"), NOW).label).toBe("unknown");
  });
});

describe("freshnessScore", () => {
  it("is 1 today, falls in a straight line, and is 0 from 90 days", () => {
    expect(freshnessScore(daysAgo(0), NOW)).toBe(1);
    expect(freshnessScore(daysAgo(45), NOW)).toBeCloseTo(0.5, 6);
    expect(freshnessScore(daysAgo(90), NOW)).toBe(0);
    expect(freshnessScore(daysAgo(500), NOW)).toBe(0);
  });

  it("is 0 without a date", () => {
    expect(freshnessScore(null, NOW)).toBe(0);
  });
});
