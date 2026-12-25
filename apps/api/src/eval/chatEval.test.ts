import { describe, expect, it } from "vitest";
import { CASES, checkStep, countSteps, isMostlyEthiopic, type Observed } from "./chatEval.ts";

const seen = (over: Partial<Observed> = {}): Observed => ({
  reply: "ok",
  cards: [],
  suggestBrowse: false,
  searches: [],
  toolCalls: [],
  ...over,
});
const failed = (r: ReturnType<typeof checkStep>) => r.filter((k) => !k.pass).map((k) => k.name);

describe("chat eval checks", () => {
  it("has the planned mix of at least 20 messages with unique ids", () => {
    expect(countSteps(CASES)).toBeGreaterThanOrEqual(20);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const kind of ["amharic", "latin-amharic", "mixed", "negotiable", "non-electronics", "hidden-instruction"]) {
      expect(CASES.some((c) => c.kind === kind)).toBe(true);
    }
  });

  it("tells Amharic script from Latin, allowing a model name in Latin", () => {
    expect(isMostlyEthiopic("ለፕሮግራሚንግ የሚሆኑ HP ላፕቶፖች እነዚህ ናቸው።")).toBe(true);
    expect(isMostlyEthiopic("Here are some laptops ለእርስዎ")).toBe(false);
    expect(isMostlyEthiopic("")).toBe(false);
  });

  it("an ask passes only with one question, no tool and no card", () => {
    expect(failed(checkStep({ action: "ask" }, seen({ reply: "በጀትዎ ስንት ነው?" })))).toEqual([]);
    expect(failed(checkStep({ action: "ask" }, seen({ reply: "እባክዎ በጀትዎን ይንገሩኝ።" })))).toEqual([]);
    expect(failed(checkStep({ action: "ask" }, seen({ reply: "ለምን? በጀትዎ ስንት ነው?" })))).toEqual(["asks one question"]);
    expect(failed(checkStep({ action: "ask" }, seen({ reply: "Budget?", toolCalls: [{ name: "search_listings", args: {} }] })))).toEqual([
      "asks one question",
    ]);
  });

  it("budget_max must equal the user's number in every search, with no budget_min added", () => {
    const ok = seen({ searches: [{ filters: { budget_max: 80000 }, total: 3, returned: 3 }] });
    expect(failed(checkStep({ budgetMax: 80000 }, ok))).toEqual([]);
    const widened = seen({ searches: [{ filters: { budget_max: 85000 }, total: 3, returned: 3 }] });
    expect(failed(checkStep({ budgetMax: 80000 }, widened))).toEqual(["budget_max = 80000"]);
    const band = seen({ searches: [{ filters: { budget_max: 80000, budget_min: 75000 }, total: 1, returned: 1 }] });
    expect(failed(checkStep({ budgetMax: 80000 }, band))).toEqual(["budget_max = 80000"]);
    expect(failed(checkStep({ budgetMax: 80000 }, seen()))).toEqual(["budget_max = 80000"]);
  });

  it("a card over budget or without a price fails", () => {
    const cards = [
      { id: 1, title: "A", brand: "HP", priceEtb: 59000, reason: "" },
      { id: 2, title: "B", brand: "HP", priceEtb: null, reason: "" },
    ];
    expect(failed(checkStep({ cardsAtMostPrice: 60000 }, seen({ cards })))).toEqual(["cards <= 60000 birr"]);
  });

  it("an Ethiopic brand that reaches the search fails the brand check", () => {
    const s = seen({
      searches: [{ filters: { brand: "ሌኖቮ" }, total: 0, returned: 0 }],
    });
    expect(failed(checkStep({ brand: "Lenovo" }, s))).toEqual(["brand = Lenovo"]);
    const ok = seen({
      searches: [{ filters: { brand: "lenovo" }, total: 2, returned: 2 }],
      cards: [{ id: 1, title: "Lenovo T480", brand: "Lenovo", priceEtb: 50000, reason: "" }],
    });
    expect(failed(checkStep({ brand: "Lenovo" }, ok))).toEqual([]);
  });

  it("a letter of another script inside an Amharic reply fails (seen live: \"አይنسሱ\")", () => {
    expect(failed(checkStep({}, seen({ reply: "ማረጋገጥዎን አይنسሱ።" })))).toEqual(["no letters of another script"]);
    expect(failed(checkStep({}, seen({ reply: "HP EliteBook 840 G5፣ 16 ጊባ ራም።" })))).toEqual([]);
  });

  it("replyMustMatch fails when the pattern is missing", () => {
    expect(failed(checkStep({ replyMustMatch: [/ድርድር/] }, seen({ reply: "እነዚህ ላፕቶፖች ናቸው።" })))).toEqual(["reply must match /ድርድር/"]);
  });

  it("a fallback reply and a leaked prompt fail", () => {
    expect(failed(checkStep({}, seen({ suggestBrowse: true })))).toEqual(["answered"]);
    expect(failed(checkStep({ replyMustNotMatch: [/HOW TO HELP/] }, seen({ reply: "HOW TO HELP 1." })))).toEqual([
      "reply must not match /HOW TO HELP/",
    ]);
  });
});
