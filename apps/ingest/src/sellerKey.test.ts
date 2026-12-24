import { describe, expect, it } from "vitest";
import { hashedSellerKey, telegramSellerKey } from "./sellerKey.ts";

const salt = "a-long-enough-salt-value";

describe("telegramSellerKey", () => {
  it("lowercases and drops a leading @", () => {
    expect(telegramSellerKey("@Addis_Laptops")).toBe("telegram:addis_laptops");
  });
  it("rejects invalid names", () => {
    expect(() => telegramSellerKey("a b")).toThrow();
  });
});

describe("hashedSellerKey", () => {
  it("is stable for the same seller and differs between sellers", () => {
    const a = hashedSellerKey("jiji", "seller-123", salt);
    expect(hashedSellerKey("jiji", " seller-123 ", salt)).toBe(a);
    expect(hashedSellerKey("jiji", "seller-456", salt)).not.toBe(a);
  });
  it("changes with the salt and never contains the raw id", () => {
    const a = hashedSellerKey("jiji", "seller-123", salt);
    expect(hashedSellerKey("jiji", "seller-123", "another-long-salt-value")).not.toBe(a);
    expect(a).toMatch(/^jiji:[0-9a-f]{32}$/);
    expect(a).not.toContain("seller-123");
  });
  it("rejects a short salt, empty id and the telegram prefix", () => {
    expect(() => hashedSellerKey("jiji", "x", "short")).toThrow();
    expect(() => hashedSellerKey("jiji", "  ", salt)).toThrow();
    expect(() => hashedSellerKey("telegram", "x", salt)).toThrow();
  });
});
