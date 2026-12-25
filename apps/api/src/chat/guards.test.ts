import { describe, expect, it } from "vitest";
import { searchFiltersSchema } from "../search/filters.ts";
import { findLoosening, findLooseningAgainstAll } from "./guards.ts";

const f = (input: Record<string, unknown>) => searchFiltersSchema.parse(input);
const fields = (list: { field: string }[]) => list.map((l) => l.field).sort();

describe("findLoosening", () => {
  it("allows the same or a stricter search", () => {
    const earlier = f({ category: "laptop", budget_max: 60000, min_ram_gb: 16 });
    expect(findLoosening(earlier, earlier)).toEqual([]);
    expect(findLoosening(earlier, f({ category: "laptop", budget_max: 50000, min_ram_gb: 32, brand: "hp" }))).toEqual([]);
  });

  it("finds a higher budget, a lower minimum budget, less RAM or storage", () => {
    const earlier = f({ budget_min: 30000, budget_max: 60000, min_ram_gb: 16, min_storage_gb: 512 });
    const later = f({ budget_min: 20000, budget_max: 70000, min_ram_gb: 8, min_storage_gb: 256 });
    expect(findLoosening(earlier, later)).toEqual([
      { field: "budget_max", from: "60000", to: "70000" },
      { field: "budget_min", from: "30000", to: "20000" },
      { field: "min_ram_gb", from: "16", to: "8" },
      { field: "min_storage_gb", from: "512", to: "256" },
    ]);
  });

  it("treats dropping a limit as loosening it", () => {
    const earlier = f({ category: "laptop", brand: "hp", condition: "new", budget_max: 60000, min_ram_gb: 16 });
    expect(fields(findLoosening(earlier, f({})))).toEqual(["brand", "budget_max", "category", "condition", "min_ram_gb"]);
  });

  it("treats a different category or brand as a different search, not a looser one", () => {
    expect(findLoosening(f({ category: "laptop", brand: "hp" }), f({ category: "phone", brand: "dell" }))).toEqual([]);
  });

  it("treats adding a condition as loosening, removing one as stricter", () => {
    expect(fields(findLoosening(f({ condition: "new" }), f({ condition: "new,used" })))).toEqual(["condition"]);
    expect(findLoosening(f({ condition: "new,used" }), f({ condition: "new" }))).toEqual([]);
  });

  it("treats turning on unstated specs as loosening", () => {
    expect(fields(findLoosening(f({ min_ram_gb: 16 }), f({ min_ram_gb: 16, include_unstated_specs: true })))).toEqual(["include_unstated_specs"]);
  });

  it("does not care about the question, paging or a budget that was not set before", () => {
    expect(findLoosening(f({ query: "a" }), f({ query: "b", offset: 8, budget_max: 90000 }))).toEqual([]);
  });
});

describe("findLooseningAgainstAll", () => {
  it("allows going back to the loosest limit already used, but not beyond it", () => {
    const earlier = [f({ budget_max: 60000 }), f({ budget_max: 50000 })];
    expect(findLooseningAgainstAll(earlier, f({ budget_max: 60000 }))).toEqual([]);
    expect(findLooseningAgainstAll(earlier, f({ budget_max: 70000 }))).toEqual([{ field: "budget_max", from: "60000", to: "70000" }]);
  });

  it("allows anything for the first search of a reply", () => {
    expect(findLooseningAgainstAll([], f({}))).toEqual([]);
  });

  it("checks each field on its own", () => {
    const earlier = [f({ budget_max: 60000, min_ram_gb: 8 }), f({ budget_max: 40000, min_ram_gb: 16 })];
    // budget back to 60k is fine; RAM 4 GB is looser than both.
    expect(fields(findLooseningAgainstAll(earlier, f({ budget_max: 60000, min_ram_gb: 4 })))).toEqual(["min_ram_gb"]);
  });
});
