import { describe, expect, it } from "vitest";
import { REMOVED, redact } from "./redact.ts";

// No phone numbers in test files: these are built from repeated digits at run time.
const nine = "9" + "1".repeat(8); // a mobile number without its leading zero
const spaced = (s: string, sep: string) => `${s.slice(0, 3)}${sep}${s.slice(3, 5)}${sep}${s.slice(5, 7)}${sep}${s.slice(7)}`;

describe("redact: phone numbers", () => {
  it.each([
    ["local mobile", "0" + nine],
    ["07 mobile", "07" + "2".repeat(8)],
    ["landline", "011" + "5".repeat(7)],
    ["+251", "+251" + nine],
    ["+251 with spaces", "+251 " + spaced(nine, " ")],
    ["+251 with dashes", "+251-" + spaced(nine, "-")],
    ["+251 keeping the zero", "+2510" + nine],
    ["00251", "00251" + nine],
    ["251 without plus", "251" + nine],
    ["spaces", "0" + spaced(nine, " ")],
    ["dashes", "0" + spaced(nine, "-")],
    ["dots", "0" + spaced(nine, ".")],
    ["a space between every digit", ("0" + nine).split("").join(" ")],
    ["no leading zero", nine],
    ["no leading zero, spaced", spaced(nine, " ")],
    ["foreign number", "+971 5" + "3".repeat(8)],
    ["keycap emoji digits", ("0" + nine).split("").map((d) => `${d}\ufe0f\u20e3`).join("")],
    ["bold unicode digits", ("0" + nine).split("").map((d) => String.fromCodePoint(0x1d7ce + Number(d))).join("")],
  ])("removes %s", (_name, phone) => {
    expect(redact(`HP 840 G5\nCall ${phone} now`)).toBe(`HP 840 G5\nCall ${REMOVED} now`);
  });

  it("removes two numbers joined by a slash or a newline", () => {
    expect(redact(`0${nine}/0${nine}`)).toBe(`${REMOVED}/${REMOVED}`);
    expect(redact(`0${nine}\n0${nine}`)).toBe(`${REMOVED}\n${REMOVED}`);
  });

  it("removes a number glued to a handle, as shops write it", () => {
    expect(redact(`Price : ask\n0${nine}@SomeShop`)).not.toMatch(/\d{4}|SomeShop/);
  });

  it("works next to Amharic text", () => {
    expect(redact(`ዋጋ 45,000 ብር ይደውሉ 0${nine}`)).toBe(`ዋጋ 45,000 ብር ይደውሉ ${REMOVED}`);
  });
});

describe("redact: handles, links and names", () => {
  it.each(["@some_seller", "@4some_seller", "https://t.me/some_seller", "t.me/some_seller", "wa.me/123", "tg://resolve?domain=x", "seller@mail.com", "www.shop.example/me", "wwww.shop.example"])(
    "removes %s",
    (contact) => expect(redact(`Inbox ${contact}`)).toBe(`Inbox ${REMOVED}`),
  );
  it("removes a name written before the contact", () => {
    expect(redact(`Call Abebe Kebede: 0${nine}`)).toBe(`Call ${REMOVED}`);
  });
});

describe("redact: things that must survive", () => {
  it.each([
    "Price 45,000",
    "Price: 45000 birr @45,000",
    "HP 840 @45k, Dell @52000birr, T480 @40000",
    "i5 @2.9ghz, DDR5 @5600MHz",
    "1,250,000 ETB",
    "45 000 birr",
    "HP EliteBook 840 G5 i5-8350U 16/256",
    "Dell Latitude 7490 16GB 512GB SSD 14 inch",
    "Resolution 3456 by 2234 pixels, 3024 x 1964",
    "RTX 4070 8 GB, i9-14980HX, 5200 Mhz",
    "Samsung S24 12+256 5000mAh 200MP",
    "970 16 512 85,000",
    "HP 45,000 / Dell 52,000 / T480 40,000",
    "SOLD",
    "2.0 GHz 1920x1080",
    "ላፕቶፕ ዋጋ 38,500 ብር",
  ])("keeps %s", (text) => expect(redact(text)).toBe(text));

  it("turns decorative letters into plain ones", () => {
    expect(redact("\u{1D5DB}\u{1D5E3} 840")).toBe("HP 840");
  });
  it("gives the same result when run twice", () => {
    const once = redact(`Call 0${nine} @shop_x 45,000`);
    expect(redact(once)).toBe(once);
  });
});
