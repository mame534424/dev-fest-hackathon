import { describe, expect, it } from "vitest";
import { collectedPostSchema, extractionResultSchema } from "./contract.ts";

describe("extractionResultSchema", () => {
  it("accepts a not-a-listing result", () => {
    expect(extractionResultSchema.safeParse({ is_listing: false, items: [] }).success).toBe(true);
  });

  it("accepts an item with unknowns as null", () => {
    const result = extractionResultSchema.safeParse({
      is_listing: true,
      items: [
        {
          category: "LAPTOP",
          brand: "HP",
          model: "EliteBook 840 G5",
          specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256, gpu: null },
          condition: "USED",
          priceEtb: null,
          priceNegotiable: true,
          location: null,
          warranty: null,
          sold: false,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('rejects a price written as text ("85k")', () => {
    const result = extractionResultSchema.safeParse({
      is_listing: true,
      items: [
        {
          category: "LAPTOP", brand: null, model: null, specs: {}, condition: "USED",
          priceEtb: "85k", priceNegotiable: false, location: null, warranty: null, sold: false,
        },
      ],
    });
    expect(result.success).toBe(false);
  });
});

describe("collectedPostSchema", () => {
  it("requires a valid url and source name", () => {
    const base = {
      source: "telegram", channel: "addis_laptops", url: "https://t.me/addis_laptops/101",
      text: "hello", postedAt: null, sellerKey: "telegram:addis_laptops", sourceAdId: null,
    };
    expect(collectedPostSchema.safeParse(base).success).toBe(true);
    expect(collectedPostSchema.safeParse({ ...base, url: "not a url" }).success).toBe(false);
    expect(collectedPostSchema.safeParse({ ...base, source: "Jiji!" }).success).toBe(false);
  });
});
