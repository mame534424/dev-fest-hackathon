import { loadConfig } from "../config.ts";
import { createPrismaClient } from "../db/client.ts";
import type { Condition } from "../generated/prisma/enums.ts";

// DEVELOPMENT ONLY. Inserts clearly fake listings (source "seed", URLs "seed://...") so search,
// chat and the UI can be built before real ingested data exists. Never run it against the demo
// or production database. Safe to run twice: rows are upserted.

const config = loadConfig();
if (config.NODE_ENV === "production") {
  console.error("Refusing to seed when NODE_ENV=production.");
  process.exit(1);
}

type SeedItem = {
  key: string; // identity_key
  brand: string;
  model: string;
  specs: Record<string, string | number>;
  offers: { seller: string; price: number | null; condition: Condition; daysAgo: number; negotiable?: boolean }[];
};

const items: SeedItem[] = [
  {
    key: "laptop|hp|elitebook 840 g5|i5-8350u|16|256",
    brand: "HP", model: "EliteBook 840 G5",
    specs: { cpu: "i5-8350U", ram_gb: 16, storage_gb: 256, screen_in: 14 },
    offers: [
      { seller: "telegram:seed_channel_a", price: 45000, condition: "USED", daysAgo: 2 },
      { seller: "telegram:seed_channel_b", price: 48000, condition: "USED", daysAgo: 12 },
    ],
  },
  {
    key: "laptop|dell|latitude 7490|i7-8650u|16|512",
    brand: "Dell", model: "Latitude 7490",
    specs: { cpu: "i7-8650U", ram_gb: 16, storage_gb: 512, screen_in: 14 },
    offers: [{ seller: "telegram:seed_channel_a", price: 52000, condition: "USED", daysAgo: 5 }],
  },
  {
    key: "laptop|lenovo|thinkpad t480|i5-8250u|8|256",
    brand: "Lenovo", model: "ThinkPad T480",
    specs: { cpu: "i5-8250U", ram_gb: 8, storage_gb: 256, screen_in: 14 },
    offers: [{ seller: "telegram:seed_channel_b", price: 40000, condition: "USED", daysAgo: 40 }],
  },
  {
    key: "laptop|apple|macbook air m1|m1|8|256",
    brand: "Apple", model: "MacBook Air M1",
    specs: { cpu: "M1", ram_gb: 8, storage_gb: 256, screen_in: 13.3 },
    offers: [
      { seller: "telegram:seed_channel_a", price: 95000, condition: "NEW", daysAgo: 3 },
      { seller: "telegram:seed_channel_b", price: null, condition: "USED", daysAgo: 9, negotiable: true },
    ],
  },
  {
    key: "laptop|asus|vivobook 15|i3-1115g4|8|256",
    brand: "Asus", model: "VivoBook 15",
    specs: { cpu: "i3-1115G4", ram_gb: 8, storage_gb: 256, screen_in: 15.6 },
    offers: [{ seller: "telegram:seed_channel_a", price: 38000, condition: "NEW", daysAgo: 1 }],
  },
];

const prisma = createPrismaClient(config.DATABASE_URL);
const dayMs = 86_400_000;
let listingCount = 0;

try {
  for (const item of items) {
    const product = await prisma.product.upsert({
      where: { identityKey: item.key },
      update: {},
      create: { category: "LAPTOP", brand: item.brand, model: item.model, specs: item.specs, identityKey: item.key },
    });
    for (const [i, offer] of item.offers.entries()) {
      const postedAt = new Date(Date.now() - offer.daysAgo * dayMs);
      const url = `seed://${item.key}/${i}`;
      const rawPost = await prisma.rawPost.upsert({
        where: { url },
        update: {},
        create: {
          source: "seed", channel: offer.seller.replace("telegram:", ""), url, sellerKey: offer.seller,
          textRedacted: `[seed] ${item.brand} ${item.model}`, postedAt, status: "EXTRACTED",
        },
      });
      await prisma.listing.upsert({
        where: {
          sellerKey_productId_condition: { sellerKey: offer.seller, productId: product.id, condition: offer.condition },
        },
        update: {},
        create: {
          productId: product.id, rawPostId: rawPost.id, sellerKey: offer.seller, priceEtb: offer.price,
          priceNegotiable: offer.negotiable ?? false, condition: offer.condition, availability: "ACTIVE", postedAt,
        },
      });
      listingCount += 1;
    }
  }
  console.log(`Seeded ${items.length} products and ${listingCount} listings (embeddings left null).`);
} finally {
  await prisma.$disconnect();
}
