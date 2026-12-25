import { describe, expect, it } from "vitest";
import { parseListingsQuery, searchFiltersSchema } from "./filters.ts";

const ok = (raw: Record<string, unknown>) => {
  const result = parseListingsQuery(raw);
  if (!result.success) throw new Error(result.error.message);
  return result.data;
};
const fails = (raw: Record<string, unknown>) => parseListingsQuery(raw).success === false;

describe("parseListingsQuery", () => {
  it("accepts no filters and applies the paging defaults", () => {
    expect(ok({})).toEqual({ include_unstated_specs: false, limit: 20, offset: 0 });
  });

  it("reads numbers from strings and the short name q", () => {
    expect(ok({ category: "laptop", budget_max: "90000", min_ram_gb: "16", q: "  laptop for design  " })).toMatchObject({
      category: "LAPTOP",
      budget_max: 90000,
      min_ram_gb: 16,
      query: "laptop for design",
    });
  });

  it("treats empty values as absent, so a half-filled form works", () => {
    expect(ok({ category: "", budget_max: "", q: "", brand: "" })).toEqual({ include_unstated_specs: false, limit: 20, offset: 0 });
  });

  it("reads conditions from a comma list, repeated keys or a single value, in any case", () => {
    expect(ok({ condition: "new, USED" }).condition).toEqual(["NEW", "USED"]);
    expect(ok({ condition: ["new", "refurbished"] }).condition).toEqual(["NEW", "REFURBISHED"]);
    expect(ok({ condition: "used" }).condition).toEqual(["USED"]);
  });

  it("does not let a person ask for UNKNOWN condition or an invalid one", () => {
    expect(fails({ condition: "unknown" })).toBe(true);
    expect(fails({ condition: "broken" })).toBe(true);
    expect(fails({ condition: "," })).toBe(true);
  });

  it("rejects an unknown category", () => {
    expect(fails({ category: "fridge" })).toBe(true);
  });

  it("rejects negative, fractional or absurd budgets", () => {
    expect(fails({ budget_max: "-1" })).toBe(true);
    expect(fails({ budget_max: "1.5" })).toBe(true);
    expect(fails({ budget_max: "abc" })).toBe(true);
    expect(fails({ budget_max: "99999999999" })).toBe(true);
  });

  it("rejects a minimum budget above the maximum, but allows equal", () => {
    expect(fails({ budget_min: "60000", budget_max: "50000" })).toBe(true);
    expect(ok({ budget_min: "50000", budget_max: "50000" }).budget_min).toBe(50000);
  });

  it("limits the page size to 50 and the offset to 1000", () => {
    expect(ok({ limit: "50" }).limit).toBe(50);
    expect(fails({ limit: "51" })).toBe(true);
    expect(fails({ limit: "0" })).toBe(true);
    expect(fails({ offset: "-1" })).toBe(true);
    expect(fails({ offset: "1001" })).toBe(true);
  });

  it("limits the length of free text and brand", () => {
    expect(fails({ q: "x".repeat(301) })).toBe(true);
    expect(fails({ brand: "x".repeat(41) })).toBe(true);
  });

  it("reads include_unstated_specs from true/false text", () => {
    expect(ok({ include_unstated_specs: "true" }).include_unstated_specs).toBe(true);
    expect(ok({ include_unstated_specs: "false" }).include_unstated_specs).toBe(false);
    expect(fails({ include_unstated_specs: "maybe" })).toBe(true);
  });

  it("ignores parameters it does not know", () => {
    expect(ok({ seller_key: "telegram:x", sort: "price" })).toEqual({ include_unstated_specs: false, limit: 20, offset: 0 });
  });
});

describe("searchFiltersSchema (used by the chat tool too)", () => {
  it("accepts real numbers and booleans, not only strings", () => {
    const parsed = searchFiltersSchema.parse({ category: "PHONE", budget_max: 30000, include_unstated_specs: true });
    expect(parsed).toMatchObject({ category: "PHONE", budget_max: 30000, include_unstated_specs: true });
  });
});
