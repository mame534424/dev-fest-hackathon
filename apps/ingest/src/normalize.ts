import type { ExtractedItem } from "./contract.ts";

// Turns the many spellings of a product into one identity_key (format: CONTRACT.md).
// It only merges spellings that are certainly the same. When in doubt two keys stay apart:
// a duplicate product is a smaller mistake than mixing two different ones.

export interface NormalizedProduct {
  brand: string | null;
  model: string | null;
  specs: ExtractedItem["specs"];
  identityKey: string;
}

type Category = ExtractedItem["category"];

const BRANDS: Record<string, string> = {
  hp: "HP", "hewlett packard": "HP", dell: "Dell", lenovo: "Lenovo", apple: "Apple", asus: "Asus", acer: "Acer",
  msi: "MSI", microsoft: "Microsoft", toshiba: "Toshiba", samsung: "Samsung", huawei: "Huawei", xiaomi: "Xiaomi",
  tecno: "Tecno", infinix: "Infinix", itel: "Itel", lg: "LG", sony: "Sony", google: "Google", oneplus: "OnePlus",
};

// Series names that belong to one maker.
const SERIES: [RegExp, string][] = [
  [/\b(elitebook|probook|zbook|omnibook|pavilion|omen|victus)\b/, "hp"],
  [/\b(latitude|inspiron|vostro|xps|alienware)\b/, "dell"],
  [/\b(thinkpad|ideapad|thinkbook|legion|loq)\b/, "lenovo"],
  [/\b(macbook|iphone)\b/, "apple"],
  [/\b(vivobook|zenbook|rog|tuf)\b/, "asus"],
  [/\b(predator|nitro|aspire)\b/, "acer"],
  [/\bgalaxy\b/, "samsung"],
  [/\b(redmi|poco)\b/, "xiaomi"],
  [/\bsurface\b/, "microsoft"],
];

const squash = (s: string) => s.toLowerCase().replace(/[|"“”'’`,;:()[\]_]/g, " ").replace(/\s+/g, " ").trim();
const words = (s: string) => new RegExp(String.raw`\b(?:${s})\b`, "g");

function normalizeBrand(category: Category, brand: string | null, model: string): string | null {
  const b = brand ? squash(brand).replace(words("inc|computers?|laptops?|electronics"), "").replace(/\s+/g, " ").trim() : "";
  if (BRANDS[b]) return b === "hewlett packard" ? "hp" : b;
  // "Redmi", "ThinkPad" or "MacBook" given as the brand, or no brand at all.
  const text = `${b} ${model}`;
  for (const [pattern, maker] of SERIES) if (pattern.test(text)) return maker;
  const first = model.split(" ")[0] ?? "";
  if (!b && category === "PHONE" && /^(?:[amf]\d{2}s?|s2\d)\b/.test(model)) return "samsung"; // "M17 5G:128/6" in a price list
  return b || (BRANDS[first] ? first : null);
}

/** Brand "Alienware", model "m16 R1": the maker becomes Dell, so the series has to move into the model. */
function withSeriesFromBrand(brand: string | null, model: string): string {
  const b = brand ? squash(brand) : "";
  if (BRANDS[b]) return model;
  const series = SERIES.map(([pattern]) => pattern.exec(b)?.[0]).find(Boolean);
  return series && !model.includes(series) ? `${series} ${model}`.trim() : model;
}

function normalizeLaptopModel(brand: string | null, model: string): string {
  let m = model
    .replace(/\bmac\s+book\b/g, "macbook").replace(/\belite\s+book\b/g, "elitebook").replace(/\bpro\s+book\b/g, "probook")
    .replace(/\bthink\s+pad\b/g, "thinkpad").replace(/\bidea\s+pad\b/g, "ideapad").replace(/\bvivo\s+book\b/g, "vivobook")
    .replace(/\bzen\s+book\b/g, "zenbook").replace(/\bpavillion\b/g, "pavilion").replace(/\blatitud\b/g, "latitude")
    .replace(/\b(elitebook|probook|zbook|latitude|inspiron|vostro|thinkpad|ideapad|vivobook|zenbook|precision)(?=\d)/g, "$1 ")
    .replace(/(?<!\bsurface )\blaptop\b/g, " ") // Surface Laptop 4 and Surface Pro 4 are different machines
    .replace(words("notebook|pc|touch ?screen|touch"), " ")
    .replace(/\b\d{2}(?:\.\d)?\s*-?\s*(?:inch(?:es)?|in)\b/g, " ")
    .replace(/\b(\d{3,4})\s*-?\s*g\s*(\d{1,2})\b/g, "$1 g$2") // 840g5, 840-G5
    .replace(/\bgen(?:eration)?\s*(\d{1,2})\b/g, "gen $1").replace(/\b(\d{1,2})(?:st|nd|rd|th)\s+gen(?:eration)?\b/g, "gen $1")
    .replace(/\b(?:nvidia )?(?:geforce )?(?:rtx|gtx)\s*\d{3,4}(?:\s*ti)?\b/g, " ") // "TUF F15 RTX 3060": a spec, not the name
    .replace(/\s+/g, " ").trim();
  // "TUF F15 Gaming" is advertising; "Pavilion Gaming" and "IdeaPad Gaming" are lines of their own.
  if (!/\b(?:pavilion|ideapad)\b/.test(m)) m = m.replace(/\s+gaming$/, "");
  if (brand === "hp") {
    if (/^(8[2-7]\d|10[34]0) g\d+/.test(m)) m = `elitebook ${m}`;
    else if (/^(4[2-7]\d|6[4-5]\d) g\d+/.test(m)) m = `probook ${m}`;
  }
  if (brand === "dell" && /^7[234]\d0$/.test(m)) m = `latitude ${m}`;
  if (brand === "lenovo" || brand === null) {
    m = m.replace(/^(thinkpad )?([tlxp]) (\d{2,3}s?)\b/, "$1$2$3");
    if (/^([tlxp]\d{3}s?|[tlxp]1[3-6]s?|x1)\b/.test(m)) m = `thinkpad ${m}`;
  }
  if (brand === "apple") {
    if (/^(air|pro)\b/.test(m)) m = `macbook ${m}`;
    m = m.replace(/\bm(\d)(pro|max|ultra)\b/g, "m$1 $2").replace(words("chip|apple"), " ");
    if (/\bm\d\b/.test(m)) m = m.replace(/\b20\d\d\b/g, " "); // the chip already says which one
  }
  return m.replace(/\s+/g, " ").trim();
}

function normalizePhoneModel(brand: string | null, model: string): string {
  let m = model
    .replace(/\+/g, " plus ") // before "S23+5G" is taken apart
    .replace(/([a-z])(\d)/g, "$1 $2").replace(/promax\b/g, "pro max").replace(/(\d)(pro|plus|ultra|max|mini|fe)\b/g, "$1 $2")
    .replace(/\b(\d+)\s*(?:gb|tb)\b/g, " ")
    .replace(/\b([a-z]) (\d{1,3}[a-z]?)\b/g, "$1$2") // Galaxy A54 and A05s, Honor X9d, Redmi K60
    .replace(words("smart ?phone|phone|dual sim"), " ")
    .replace(/\s+/g, " ").trim();
  if (brand === "apple" && !m.startsWith("iphone")) m = `iphone ${m}`;
  if (brand === "samsung" && /^([asmzf]\d|note)/.test(m)) m = `galaxy ${m}`;
  if (brand === "samsung") m = m.replace(/^(galaxy s2[2-9].*) 5g$/, "$1"); // sold only with 5G, so "S22" is the same phone
  if (brand === "samsung") m = m.replace(/^galaxy (fold|flip)\b|^z? ?(fold|flip)\b/, (_all, a, b) => `galaxy z ${a ?? b}`);
  return m.replace(/\s+/g, " ").trim();
}

export function normalizeCpu(cpu: string): string {
  const c = squash(cpu.replace(/[®™]|\((?:r|tm)\)/gi, " "))
    .replace(words("intel|amd|apple|core|processor|cpu|chip|silicon"), " ")
    .replace(/[@].*$/, "").replace(/\b\d+(?:\.\d+)?\s*ghz\b/g, " ").replace(/\s+/g, " ").trim();
  const intel = c.match(/\bi\s?([3579])\s*-?\s*(\d{4,5}[a-z]{0,2}\d?)\b/);
  if (intel) return `i${intel[1]}-${intel[2]}`;
  const gen = c.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*-?\s*gen/) ?? c.match(/\bgen(?:eration)?\s*(\d{1,2})\b/) ?? c.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/);
  const family = c.match(/\bi\s?([3579])\b/);
  if (family) return gen ? `i${family[1]} gen ${gen[1]}` : `i${family[1]}`;
  const ryzen = c.match(/\bryzen\s*(\d)\s*-?\s*(?:pro\s*)?(\d{3,4}[a-z]{0,2})?\b/);
  if (ryzen) return ryzen[2] ? `ryzen ${ryzen[1]} ${ryzen[2]}` : `ryzen ${ryzen[1]}`;
  const ultra = c.match(/\bultra\s*(\d)\s*-?\s*(\d{3}[a-z]{0,2})?\b/);
  if (ultra) return ultra[2] ? `ultra ${ultra[1]} ${ultra[2]}` : `ultra ${ultra[1]}`;
  return c.replace(/\bm(\d)(pro|max|ultra)\b/, "m$1 $2");
}

/** Sellers write 1 TB as 1000, 1024 or "1 TB". One value for all. */
function normalizeStorage(gb: number): number {
  const tb = Math.round(gb / 1000);
  return tb >= 1 && [1000, 1024].some((unit) => gb === tb * unit) ? tb * 1024 : gb;
}

/** Display names keep the seller's capitals where the model name is simple; keys are always lowercase. */
function displayModel(model: string): string {
  const special: Record<string, string> = {
    elitebook: "EliteBook", probook: "ProBook", zbook: "ZBook", omnibook: "OmniBook", thinkpad: "ThinkPad", ideapad: "IdeaPad",
    thinkbook: "ThinkBook", macbook: "MacBook", vivobook: "VivoBook", zenbook: "ZenBook", iphone: "iPhone", xps: "XPS",
    rog: "ROG", tuf: "TUF", loq: "LOQ", se: "SE", fe: "FE", poco: "POCO",
  };
  return model.split(" ").map((w) => special[w] ?? (/\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}

export function normalizeProduct(item: Pick<ExtractedItem, "category" | "brand" | "model" | "specs">): NormalizedProduct {
  const rawModel = withSeriesFromBrand(item.brand, item.model ? squash(item.model) : "");
  const brand = normalizeBrand(item.category, item.brand, rawModel);
  const withoutBrand = brand ? rawModel.replace(new RegExp(String.raw`^(?:${brand}|hewlett packard)\b\s*`), "") : rawModel;
  const specs = { ...item.specs };
  if (typeof specs.storage_gb === "number") specs.storage_gb = normalizeStorage(specs.storage_gb);

  let model = withoutBrand;
  if (item.category === "LAPTOP") model = normalizeLaptopModel(brand, withoutBrand);
  if (item.category === "PHONE") model = normalizePhoneModel(brand, withoutBrand);

  let cpu = typeof specs.cpu === "string" ? normalizeCpu(specs.cpu) : "";
  if (item.category === "LAPTOP" && brand === "apple" && model.startsWith("macbook")) {
    // "MacBook Air" + M1 and "MacBook Air M1" are the same machine.
    const chip = model.match(/\bm\d(?: (?:pro|max|ultra))?\b/)?.[0];
    if (chip && !cpu) {
      cpu = chip;
      specs.cpu = chip.replace(/\b[a-z]/g, (c) => c.toUpperCase());
    } else if (!chip && /^m\d/.test(cpu)) model = `${model} ${cpu}`.replace(/\b20\d\d\b/g, " ").replace(/\s+/g, " ");
  }

  const part = (v: unknown) => (v === null || v === undefined || v === "" ? "unknown" : squash(String(v)));
  const keyParts: Record<Category, unknown[]> = {
    LAPTOP: [brand, model, cpu, specs.ram_gb, specs.storage_gb],
    PHONE: [brand, model, specs.ram_gb, specs.storage_gb],
    TV: [brand, model, specs.screen_in, specs.resolution],
  };
  return {
    brand: brand ? (BRANDS[brand] ?? displayModel(brand)) : null,
    model: model ? displayModel(model) : null,
    specs,
    identityKey: [item.category.toLowerCase(), ...keyParts[item.category].map(part)].join("|"),
  };
}

export function identityKey(item: Pick<ExtractedItem, "category" | "brand" | "model" | "specs">): string {
  return normalizeProduct(item).identityKey;
}
