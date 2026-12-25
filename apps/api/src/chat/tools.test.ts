import { describe, expect, it } from "vitest";
import { searchListingsArgs } from "./tools.ts";

describe("search_listings arguments", () => {
  it("refuses a brand in Ethiopic letters, which would match no listing, and says how to write it", () => {
    const r = searchListingsArgs.safeParse({ brand: "ሌኖቮ" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/Latin letters.*Lenovo/);
    expect(searchListingsArgs.safeParse({ brand: "Lenovo" }).success).toBe(true);
  });
});
