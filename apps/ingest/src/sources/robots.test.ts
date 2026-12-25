import { describe, expect, it } from "vitest";
import { parseRobots } from "./robots.ts";

describe("parseRobots", () => {
  const allowed = parseRobots(
    "User-agent: BadBot\nUser-agent: OtherBot\nDisallow: /\n\nUser-agent: *\nAllow: /\nDisallow: /search\nDisallow: /*?minPrice= # filters\nDisallow: /*.pdf$\n",
    "our-reader",
  );
  it("uses the group for everyone, not the ones for named crawlers", () => {
    expect(allowed("/laptops?page=2")).toBe(true);
    expect(allowed("/search?q=hp")).toBe(false);
  });
  it("understands * and $", () => {
    expect(allowed("/laptops?minPrice=5")).toBe(false);
    expect(allowed("/list.pdf")).toBe(false);
    expect(allowed("/list.pdf.html")).toBe(true);
  });
  it("obeys a group with our own name", () => {
    expect(parseRobots("User-agent: *\nAllow: /\nUser-agent: Our-Reader\nDisallow: /", "our-reader")("/x")).toBe(false);
  });
  it("lets the longer rule win, and an empty Disallow forbids nothing", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /shop\nAllow: /shop/laptops", "x");
    expect([rules("/shop/tv"), rules("/shop/laptops/1")]).toEqual([false, true]);
    expect(parseRobots("User-agent: *\nDisallow:", "x")("/a")).toBe(true);
  });
});
