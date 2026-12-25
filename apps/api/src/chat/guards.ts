import type { SearchFilters } from "../search/filters.ts";

// "Never silently relax a hard constraint" (agent.md), enforced in code for one reply: a later
// search in the same reply may not be looser than the limits already used in that reply. Loosening
// needs the user's agreement, which can only arrive in their next message.
//
// Changing to another category or brand is a different search, not a looser one (the user may ask
// about two brands). Dropping a category, brand or condition, or moving a number the wrong way, is.

export interface Loosening {
  field: string;
  from: string;
  to: string;
}

const show = (value: unknown) => (value === undefined ? "none" : Array.isArray(value) ? value.join(",") : String(value));

export function findLoosening(earlier: SearchFilters, later: SearchFilters): Loosening[] {
  const found: Loosening[] = [];
  const add = (field: string, from: unknown, to: unknown) => found.push({ field, from: show(from), to: show(to) });

  if (earlier.budget_max !== undefined && (later.budget_max === undefined || later.budget_max > earlier.budget_max)) {
    add("budget_max", earlier.budget_max, later.budget_max);
  }
  if (earlier.budget_min !== undefined && (later.budget_min === undefined || later.budget_min < earlier.budget_min)) {
    add("budget_min", earlier.budget_min, later.budget_min);
  }
  if (earlier.min_ram_gb !== undefined && (later.min_ram_gb === undefined || later.min_ram_gb < earlier.min_ram_gb)) {
    add("min_ram_gb", earlier.min_ram_gb, later.min_ram_gb);
  }
  if (earlier.min_storage_gb !== undefined && (later.min_storage_gb === undefined || later.min_storage_gb < earlier.min_storage_gb)) {
    add("min_storage_gb", earlier.min_storage_gb, later.min_storage_gb);
  }
  if (earlier.category !== undefined && later.category === undefined) add("category", earlier.category, undefined);
  if (earlier.brand !== undefined && later.brand === undefined) add("brand", earlier.brand, undefined);
  if (earlier.condition !== undefined) {
    const allowed = new Set(earlier.condition);
    if (later.condition === undefined || later.condition.some((c) => !allowed.has(c))) {
      add("condition", earlier.condition, later.condition);
    }
  }
  if (!earlier.include_unstated_specs && later.include_unstated_specs) {
    add("include_unstated_specs", false, true);
  }
  return found;
}

/**
 * The loosenings of `later` against the searches made earlier in the same reply. A field counts
 * as loosened only when `later` is looser than EVERY earlier search on it, i.e. looser than the
 * loosest limit already used. So the model may narrow a search and then go back to the limit it
 * started from (the user's), but never beyond it.
 */
export function findLooseningAgainstAll(earlierSearches: SearchFilters[], later: SearchFilters): Loosening[] {
  const [first, ...rest] = earlierSearches;
  if (!first) return [];
  const againstRest = rest.map((earlier) => new Set(findLoosening(earlier, later).map((l) => l.field)));
  return findLoosening(first, later).filter((l) => againstRest.every((fields) => fields.has(l.field)));
}
