-- Seller-key dedupe: see architecture.md §5 and apps/ingest/CONTRACT.md.
-- AlterTable
ALTER TABLE "raw_posts" ADD COLUMN     "seller_key" TEXT;

-- AlterTable
ALTER TABLE "listings" ADD COLUMN     "price_history" JSONB,
ADD COLUMN     "seller_key" TEXT,
ADD COLUMN     "source_ad_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "listings_seller_key_product_id_condition_key" ON "listings"("seller_key", "product_id", "condition");

