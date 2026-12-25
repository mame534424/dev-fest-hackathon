import { describe, expect, it } from "vitest";
import { identityKey, normalizeCpu, normalizeProduct } from "./normalize.ts";

const laptop = (brand: string | null, model: string | null, specs = {}) => identityKey({ category: "LAPTOP", brand, model, specs });
const phone = (brand: string | null, model: string, specs = {}) => identityKey({ category: "PHONE", brand, model, specs });
const g5 = { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256 };

describe("identityKey", () => {
  it.each([
    ["HP", "840g5"], [null, "EliteBook 840 G5"], ["HP", "HP 840 G5"], ["hp", "Elite Book 840-G5"], ["HP", "EliteBook 840 G5 Notebook PC"],
    ["Hewlett Packard", "elitebook840 G5"], ["HP", 'EliteBook 840 G5 14 inch'],
  ])("gives one key for %s / %s", (brand, model) => {
    expect(laptop(brand, model, g5)).toBe("laptop|hp|elitebook 840 g5|i5-8350u|16|256");
  });

  it("matches the keys in the contract and the seed data", () => {
    expect(laptop("Dell", "7490", { cpu: "Core i7 8650U", ram_gb: 16, storage_gb: 512 })).toBe("laptop|dell|latitude 7490|i7-8650u|16|512");
    expect(laptop("Lenovo", "T480", { cpu: "i5-8250U", ram_gb: 8, storage_gb: 256 })).toBe("laptop|lenovo|thinkpad t480|i5-8250u|8|256");
    for (const model of ["MacBook Air M1", "MacBook Air", "Mac Book Air 2020 M1 chip"]) {
      expect(laptop("Apple", model, { cpu: "Apple M1", ram_gb: 8, storage_gb: 256 })).toBe("laptop|apple|macbook air m1|m1|8|256");
    }
    expect(laptop("Asus", "VivoBook 15", { cpu: "i3-1115G4", ram_gb: 8, storage_gb: 256 })).toBe("laptop|asus|vivobook 15|i3-1115g4|8|256");
    expect(phone("Samsung", "Galaxy A54", { ram_gb: 8, storage_gb: 128 })).toBe("phone|samsung|galaxy a54|8|128");
    expect(identityKey({ category: "TV", brand: "LG", model: "43UM7000", specs: { screen_in: 43, resolution: "4K" } })).toBe("tv|lg|43um7000|43|4k");
  });

  it("writes unknown parts as unknown", () => {
    expect(laptop("HP", null)).toBe("laptop|hp|unknown|unknown|unknown|unknown");
  });

  it("keeps different machines apart", () => {
    const keys = [
      laptop("HP", "EliteBook 840 G5", g5), laptop("HP", "EliteBook 840 G6", g5), laptop("HP", "EliteBook 840 G5", { ...g5, ram_gb: 8 }),
      laptop("HP", "EliteBook 840 G5", { ...g5, cpu: "i5 8th gen" }), laptop("Lenovo", "T480", g5), laptop("Lenovo", "T480s", g5),
      laptop("Apple", "MacBook Pro M1 Pro"), laptop("Apple", "MacBook Pro M1"), laptop("Apple", "MacBook Pro 2017"), laptop("Apple", "MacBook Pro 2019"),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps Laptop in the name of a Surface Laptop, and drops it elsewhere", () => {
    const model = (brand: string, name: string) => normalizeProduct({ category: "LAPTOP", brand, model: name, specs: {} }).model;
    expect(model("Microsoft", "Surface Laptop 4")).toBe("Surface Laptop 4");
    expect(model("Microsoft", "Surface Laptop Go")).toBe("Surface Laptop Go");
    expect(model("Microsoft", "Surface Laptop Studio")).toBe("Surface Laptop Studio");
    expect(model("Microsoft", "Surface Pro 4 Laptop")).toBe("Surface Pro 4");
    expect(model("Dell", "Latitude 7490 Laptop")).toBe("Latitude 7490");
    expect(laptop("Microsoft", "Surface Laptop 4")).not.toBe(laptop("Microsoft", "Surface Pro 4"));
  });

  it.each([
    ["Acer", "Predator PTX17 Gaming", "Predator PTX17"], ["Asus", "TUF F15 Gaming Laptop", "TUF F15"], ["HP", "Victus Gaming", "Victus"],
    ["HP", "Pavilion Gaming 15", "Pavilion Gaming 15"], ["HP", "Pavilion Gaming Laptop", "Pavilion Gaming"], ["HP", "Pavilion 15 Gaming", "Pavilion 15 Gaming"],
    ["Lenovo", "IdeaPad Gaming 3", "IdeaPad Gaming 3"],
  ])("Gaming at the end of %s %s", (brand, name, expected) => {
    expect(normalizeProduct({ category: "LAPTOP", brand, model: name, specs: {} }).model).toBe(expected);
  });

  it("drops a graphics card from the model name", () => {
    const model = (name: string) => normalizeProduct({ category: "LAPTOP", brand: "MSI", model: name, specs: {} }).model;
    expect(model("Vector GP78 HX RTX 4080")).toBe(model("Vector GP78 HX"));
    expect(model("TUF F15 NVIDIA GeForce RTX 3070 Ti GAMING")).toBe("TUF F15");
    expect(model("Raider GE76")).toBe("Raider GE76");
  });

  it("keeps a series that was given as the brand", () => {
    const named = (brand: string, name: string | null) => normalizeProduct({ category: "LAPTOP", brand, model: name, specs: {} });
    expect(named("Alienware", "m16 R1")).toMatchObject({ brand: "Dell", model: "Alienware M16 R1" });
    expect(named("Alienware", "Alienware m16 R1")).toMatchObject({ brand: "Dell", model: "Alienware M16 R1" });
    expect(named("ThinkPad", "T480").identityKey).toBe(named("Lenovo", "T480").identityKey);
    expect(named("Dell", "G15").model).toBe("G15");
  });

  it("treats 1 TB as one size", () => {
    expect(laptop("HP", "x", { storage_gb: 1000 })).toBe(laptop("HP", "x", { storage_gb: 1024 }));
  });

  it("handles phone spellings", () => {
    expect(phone("Apple", "iPhone13ProMax")).toBe(phone(null, "iPhone 13 Pro Max 256GB"));
    expect(phone("Samsung", "a54")).toBe(phone("Samsung", "Galaxy A 54"));
    expect(phone("Redmi", "Redmi Note 12")).toBe("phone|xiaomi|redmi note 12|unknown|unknown");
  });

  it("reads the short names of phone price lists", () => {
    const model = (brand: string, name: string) => normalizeProduct({ category: "PHONE", brand, model: name, specs: {} }).model;
    expect(model("Samsung", "S23+5G")).toBe("Galaxy S23 Plus");
    expect(model("Samsung", "S24FE 5G")).toBe("Galaxy S24 FE");
    expect(model("Apple", "15ProMax")).toBe("iPhone 15 Pro Max");
    expect(model("Honor", "X9D")).toBe("X9D");
    expect(phone("Samsung", "Galaxy A 05s")).toBe(phone("Samsung", "A05s"));
    for (const name of ["Galaxy Flip 7", "Z Flip7", "Flip 7"]) expect(phone("Samsung", name)).toBe(phone("Samsung", "Galaxy Z Flip 7"));
    expect(phone(null, "M17 5G")).toBe(phone("Samsung", "Galaxy M17 5G"));
    expect(phone("Samsung", "S20 5G")).not.toBe(phone("Samsung", "S20"));
    expect(phone("Samsung", "A17 5G")).not.toBe(phone("Samsung", "A17"));
  });

  it("can't be broken by a | in the text", () => {
    expect(laptop("HP", "840 G5 | cheap").split("|")).toHaveLength(6);
  });
});

describe("normalizeCpu", () => {
  it.each([
    ["Intel® Core™ i5-8350U", "i5-8350u"], ["i5 8350u @ 1.7GHz", "i5-8350u"], ["Intel(R) Core(TM) i7-1145G7", "i7-1145g7"],
    ["core i5 8th generation", "i5 gen 8"], ["i7-8th gen", "i7 gen 8"], ["Core™i5-6th Gen", "i5 gen 6"], ["Core i7", "i7"],
    ["i5 11th", "i5 gen 11"], ["i5 12th", "i5 gen 12"], ["i5 11th gen", "i5 gen 11"], ["i5-1135G7", "i5-1135g7"], ["11th i5-1135G7", "i5-1135g7"],
    ["AMD Ryzen 7 5800H", "ryzen 7 5800h"], ["Core Ultra 7 155H", "ultra 7 155h"], ["Ultra 9 - 185H", "ultra 9 185h"],
    ["M1Pro", "m1 pro"], ["i9-14980HX", "i9-14980hx"], ["Celeron N4020", "celeron n4020"],
  ])("%s", (raw, expected) => expect(normalizeCpu(raw)).toBe(expected));
});

describe("normalizeProduct", () => {
  it("gives clean display names", () => {
    expect(normalizeProduct({ category: "LAPTOP", brand: "hp", model: "840g5", specs: g5 })).toMatchObject({ brand: "HP", model: "EliteBook 840 G5" });
    expect(normalizeProduct({ category: "LAPTOP", brand: null, model: "macbook air", specs: { cpu: "M1" } })).toMatchObject({ brand: "Apple", model: "MacBook Air M1" });
  });
});
