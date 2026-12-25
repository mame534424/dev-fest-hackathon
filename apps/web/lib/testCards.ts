// Test helper: listing cards shaped like GET /listings returns them. Not used by the app.
import type { ChatCard } from "./chat";
import type { ListingCard } from "./listings";

export function fullCard(overrides: Partial<ListingCard> = {}): ListingCard {
  return {
    id: 316,
    title: "Lenovo ThinkPad T480S",
    category: "LAPTOP",
    brand: "Lenovo",
    model: "ThinkPad T480S",
    specs: { cpu: "i7-8650U", ram_gb: 16, storage_gb: 512, gpu: "Intel UHD 620", screen_in: 14 },
    priceEtb: 58500,
    priceNegotiable: false,
    condition: "USED",
    location: "Bole",
    warranty: "3 months",
    sellerClaims: { battery: "90%" },
    store: { id: 1, name: "Nat Computers", url: "https://t.me/natComputers" },
    source: "telegram",
    url: "https://t.me/natComputers/18263",
    postedAt: "2026-12-23T12:00:00.000Z",
    lastSeenAt: "2026-12-25T12:00:00.000Z",
    freshness: { label: "recent", ageDays: 2 },
    similarity: null,
    ...overrides,
  };
}

/** Everything the advert can leave out, left out. */
export function bareCard(overrides: Partial<ListingCard> = {}): ListingCard {
  return fullCard({
    title: "HP (model not stated)",
    brand: "HP",
    model: null,
    specs: {},
    priceEtb: null,
    priceNegotiable: false,
    condition: "UNKNOWN",
    location: null,
    warranty: null,
    sellerClaims: null,
    store: null,
    postedAt: null,
    lastSeenAt: "2026-12-25T12:00:00.000Z",
    freshness: { label: "unknown", ageDays: null },
    ...overrides,
  });
}

export const withReason = (card: ListingCard, reason: string): ChatCard => ({ ...card, reason });
