import { describe, expect, it } from "vitest";
import {
  ageText,
  allSpecs,
  conditionText,
  dateText,
  hostOf,
  keySpecsLine,
  priceText,
  sellerClaimLines,
  sellerQuestions,
  specValue,
  missingSpecs,
} from "./format";
import { defaultLang, STRINGS } from "./i18n";
import { bareCard, fullCard } from "./testCards";

const en = STRINGS.en;
const am = STRINGS.am;

describe("priceText", () => {
  it("shows the price with thousands separators", () => {
    expect(priceText({ priceEtb: 58500, priceNegotiable: false }, en)).toBe("58,500 ETB");
  });
  it("says when the price is not stated, never a number", () => {
    expect(priceText({ priceEtb: null, priceNegotiable: false }, en)).toBe("Price not stated");
    expect(priceText({ priceEtb: null, priceNegotiable: true }, en)).toBe("Price not stated (negotiable)");
  });
  it("marks a negotiable price", () => {
    expect(priceText({ priceEtb: 40000, priceNegotiable: true }, en)).toBe("40,000 ETB (negotiable)");
  });
  it("works in Amharic", () => {
    expect(priceText({ priceEtb: null, priceNegotiable: false }, am)).toBe("ዋጋ አልተገለጸም");
  });
});

describe("conditionText and ageText", () => {
  it("never turns an unstated condition into new or used", () => {
    expect(conditionText("UNKNOWN", en)).toBe("Condition not stated");
    expect(conditionText("USED", en)).toBe("Used");
  });
  it("says today, N days ago, or unknown", () => {
    expect(ageText({ freshness: { label: "recent", ageDays: 0 } }, en)).toBe("Posted today");
    expect(ageText({ freshness: { label: "recent", ageDays: 1 } }, en)).toBe("Posted 1 day ago");
    expect(ageText({ freshness: { label: "possibly_outdated", ageDays: 40 } }, en)).toBe("Posted 40 days ago");
    expect(ageText({ freshness: { label: "unknown", ageDays: null } }, en)).toBe("Post date unknown");
  });
});

describe("specs", () => {
  it("adds units and writes 1024 GB as 1 TB", () => {
    expect(specValue("ram_gb", 16, en)).toBe("16 GB");
    expect(specValue("storage_gb", 1024, en)).toBe("1 TB");
    expect(specValue("storage_gb", 512, en)).toBe("512 GB");
    expect(specValue("screen_in", 15.6, en)).toBe('15.6"');
    expect(specValue("battery_mah", 5000, en)).toBe("5,000 mAh");
    expect(specValue("smart", true, en)).toBe("Yes");
    expect(specValue("cpu", "i5 8th gen", en)).toBe("i5 8th gen");
  });

  it("shows the key specs in order, only the stated ones", () => {
    expect(keySpecsLine(fullCard(), en)).toBe('i7-8650U · 16 GB RAM · 512 GB · Intel UHD 620 · 14"');
    expect(keySpecsLine(fullCard({ specs: { ram_gb: 8 } }), en)).toBe("8 GB RAM");
    expect(keySpecsLine(bareCard(), en)).toBe("");
  });

  it("lists every usual spec in the details, marking missing ones as not stated, then extras", () => {
    const rows = allSpecs(fullCard({ specs: { ram_gb: 8, touchscreen: true } }), en);
    expect(rows.slice(0, 5)).toEqual([
      { label: "Processor", value: "Not stated", known: false },
      { label: "RAM", value: "8 GB", known: true },
      { label: "Storage", value: "Not stated", known: false },
      { label: "Graphics", value: "Not stated", known: false },
      { label: "Screen", value: "Not stated", known: false },
    ]);
    expect(rows[5]).toEqual({ label: "touchscreen", value: "Yes", known: true });
  });

  it("uses the right specs for phones and TVs", () => {
    expect(allSpecs(fullCard({ category: "TV", specs: { screen_in: 43 } }), en).map((r) => r.label)).toEqual(["Screen", "Resolution", "Smart TV"]);
    expect(keySpecsLine(fullCard({ category: "PHONE", specs: { ram_gb: 8, storage_gb: 128, camera_mp: 50 } }), en)).toBe("8 GB RAM · 128 GB · 50 MP");
  });
});

describe("missingSpecs", () => {
  it("is empty when the essential specs are stated", () => {
    expect(missingSpecs(fullCard(), en)).toEqual([]);
  });
  it("names the essential specs the advert leaves out", () => {
    expect(missingSpecs(bareCard(), en)).toEqual(["Processor", "RAM", "Storage"]);
    expect(missingSpecs(fullCard({ category: "TV", specs: { screen_in: 43 } }), en)).toEqual(["Resolution"]);
  });
});

describe("sellerQuestions", () => {
  it("always asks about availability, and about what is missing", () => {
    const q = sellerQuestions(bareCard(), en);
    expect(q[0]).toBe("Is it still available?");
    expect(q).toContain("What is the price?");
    expect(q).toContain("Is it new or used? If used, for how long?");
    expect(q).toContain("What is the RAM?");
    expect(q).toContain("What is the processor?");
    expect(q).toContain("Does it come with a warranty? For how long?");
    expect(q).toContain("Where can I see it before paying?");
  });

  it("asks whether an old price still holds, and not about things the advert states", () => {
    const q = sellerQuestions(fullCard({ freshness: { label: "possibly_outdated", ageDays: 40 } }), en);
    expect(q).toContain("The post is 40 days old. Is the price still 58,500 ETB?");
    expect(q).not.toContain("What is the price?");
    expect(q).not.toContain("Is it new or used? If used, for how long?");
    expect(q).not.toContain("Does it come with a warranty? For how long?");
  });

  it("asks for the best price when the advert says negotiable", () => {
    expect(sellerQuestions(fullCard({ priceNegotiable: true }), en)).toContain("What is your best price?");
  });

  it("does not ask about the battery of a new item or a TV", () => {
    expect(sellerQuestions(fullCard({ condition: "NEW" }), en).some((q) => q.includes("battery"))).toBe(false);
    expect(sellerQuestions(fullCard({ category: "TV", specs: {} }), en).some((q) => q.includes("battery"))).toBe(false);
  });
});

describe("helpers", () => {
  it("turns seller claims of any shape into lines", () => {
    expect(sellerClaimLines({ battery: "90%", like_new: true, empty: "" })).toEqual(["battery: 90%", "like new: true"]);
    expect(sellerClaimLines(["comes with bag", " "])).toEqual(["comes with bag"]);
    expect(sellerClaimLines(null)).toEqual([]);
  });

  it("formats dates in UTC and survives bad ones", () => {
    expect(dateText("2026-12-23T12:00:00.000Z", "en")).toBe("Dec 23, 2026");
    expect(dateText(null, "en")).toBeNull();
    expect(dateText("not a date", "en")).toBeNull();
  });

  it("shows the host of a link", () => {
    expect(hostOf("https://www.addiyon.com/listing/x")).toBe("addiyon.com");
    expect(hostOf("https://t.me/natComputers/1")).toBe("t.me");
  });

  it("picks Amharic only when Telegram says am", () => {
    expect(defaultLang("am")).toBe("am");
    expect(defaultLang("am-ET")).toBe("am");
    expect(defaultLang("en")).toBe("en");
    expect(defaultLang(undefined)).toBe("en");
  });

  it("has the same interface texts in both languages", () => {
    expect(Object.keys(am).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(am.q).sort()).toEqual(Object.keys(en.q).sort());
  });
});
