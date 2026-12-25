import type { Strings } from "./i18n";
import type { ListingCard } from "./listings";

// Turns the facts on a card into text for people. Pure functions, tested in format.test.ts.
// Rule: a fact the advert did not state is shown as "not stated", never guessed or left blank.

const number = (n: number) => n.toLocaleString("en-US");

export function priceText(card: Pick<ListingCard, "priceEtb" | "priceNegotiable">, t: Strings): string {
  if (card.priceEtb === null) return card.priceNegotiable ? `${t.priceNotStated} (${t.negotiable})` : t.priceNotStated;
  const amount = `${number(card.priceEtb)} ETB`;
  return card.priceNegotiable ? `${amount} (${t.negotiable})` : amount;
}

export function conditionText(condition: ListingCard["condition"], t: Strings): string {
  return { NEW: t.new, USED: t.used, REFURBISHED: t.refurbished, UNKNOWN: t.conditionNotStated }[condition];
}

export function ageText(card: Pick<ListingCard, "freshness">, t: Strings): string {
  const days = card.freshness.ageDays;
  if (days === null) return t.dateUnknown;
  return days === 0 ? t.postedToday : t.postedDaysAgo(days);
}

const gb = (value: number) => (value >= 1024 && value % 1024 === 0 ? `${value / 1024} TB` : `${number(value)} GB`);

/** One spec value as text. Numbers get their unit; anything else is shown as the advert wrote it. */
export function specValue(key: string, value: string | number | boolean, t: Strings): string {
  if (typeof value === "boolean") return value ? t.yes : t.no;
  if (typeof value === "number") {
    if (key === "ram_gb" || key === "storage_gb") return gb(value);
    if (key === "screen_in") return `${value}"`;
    if (key === "camera_mp") return `${value} MP`;
    if (key === "battery_mah") return `${number(value)} mAh`;
    return String(value);
  }
  return value;
}

/** The specs that matter most for each kind of item, in the order people compare them. */
export const KEY_SPECS: Record<ListingCard["category"], string[]> = {
  LAPTOP: ["cpu", "ram_gb", "storage_gb", "gpu", "screen_in"],
  PHONE: ["ram_gb", "storage_gb", "camera_mp", "battery_mah"],
  TV: ["screen_in", "resolution", "smart"],
};

/** Specs that must be known to choose well; when missing, the card says so. */
const ESSENTIAL: Record<ListingCard["category"], string[]> = {
  LAPTOP: ["cpu", "ram_gb", "storage_gb"],
  PHONE: ["ram_gb", "storage_gb"],
  TV: ["screen_in", "resolution"],
};

export function keySpecsLine(card: Pick<ListingCard, "category" | "specs">, t: Strings): string {
  return KEY_SPECS[card.category]
    .filter((key) => card.specs[key] !== undefined)
    .map((key) => {
      const value = specValue(key, card.specs[key]!, t);
      return key === "ram_gb" ? `${value} RAM` : value;
    })
    .join(" · ");
}

/** Every spec for the details sheet: the usual ones first (marked "not stated" when missing), then any others. */
export function allSpecs(card: Pick<ListingCard, "category" | "specs">, t: Strings): { label: string; value: string; known: boolean }[] {
  const usual = KEY_SPECS[card.category];
  const rows = usual.map((key) => {
    const v = card.specs[key];
    return { label: t.spec[key] ?? key, value: v === undefined ? t.notStated : specValue(key, v, t), known: v !== undefined };
  });
  const extra = Object.keys(card.specs)
    .filter((key) => !usual.includes(key))
    .map((key) => ({ label: t.spec[key] ?? key.replace(/_/g, " "), value: specValue(key, card.specs[key]!, t), known: true }));
  return [...rows, ...extra];
}

/**
 * Essential specs the advert leaves out, shown on the card as "Not stated: ...". Price, condition and
 * date are not listed here: their own lines already say "not stated".
 */
export function missingSpecs(card: Pick<ListingCard, "category" | "specs">, t: Strings): string[] {
  return ESSENTIAL[card.category].filter((key) => card.specs[key] === undefined).map((key) => t.spec[key] ?? key);
}

/** Questions worth asking the seller, built only from what the advert does or does not say. */
export function sellerQuestions(card: ListingCard, t: Strings): string[] {
  const q: string[] = [t.q.available];
  if (card.priceEtb === null) q.push(t.q.price);
  else if (card.priceNegotiable) q.push(t.q.bestPrice);
  if (card.priceEtb !== null && card.freshness.ageDays !== null && card.freshness.ageDays > 7) {
    q.push(t.q.stillPrice(card.freshness.ageDays, priceText({ priceEtb: card.priceEtb, priceNegotiable: false }, t)));
  }
  if (card.condition === "UNKNOWN") q.push(t.q.condition);
  for (const key of ESSENTIAL[card.category]) {
    if (card.specs[key] === undefined) {
      const label = t.spec[key] ?? key;
      // "RAM" stays as it is; "Processor" becomes "processor" inside a sentence.
      q.push(t.q.missing(/^[A-Z0-9 ]+$/.test(label) ? label : label.toLowerCase()));
    }
  }
  if ((card.category === "LAPTOP" || card.category === "PHONE") && card.condition !== "NEW") q.push(t.q.battery);
  if (!card.warranty) q.push(t.q.warranty);
  if (!card.location) q.push(t.q.where);
  return q;
}

/** "seller_claims" can be any JSON; show it as short "label: value" lines. */
export function sellerClaimLines(claims: unknown): string[] {
  if (claims === null || claims === undefined) return [];
  if (typeof claims === "string") return claims.trim() ? [claims.trim()] : [];
  if (Array.isArray(claims)) return claims.flatMap((c) => sellerClaimLines(c));
  if (typeof claims === "object") {
    return Object.entries(claims as Record<string, unknown>).flatMap(([k, v]) => {
      if (v === null || v === undefined || v === "") return [];
      const value = typeof v === "object" ? JSON.stringify(v) : String(v);
      return [`${k.replace(/_/g, " ")}: ${value}`];
    });
  }
  return [String(claims)];
}

export function dateText(iso: string | null, lang: "en" | "am"): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  // Gregorian date, numeric, the same for everyone. (Ethiopian calendar dates: a possible later improvement.)
  return date.toLocaleDateString(lang === "am" ? "en-GB" : "en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
