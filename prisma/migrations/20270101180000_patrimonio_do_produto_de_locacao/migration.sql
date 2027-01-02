-- O patrimônio do produto de locação (01/01/2027): de onde vem o custo do
-- painel no resultado da locação. Nulo nos produtos que já existem.
ALTER TABLE "products" ADD COLUMN "rentalAssetId" TEXT;

CREATE INDEX "products_rentalAssetId_idx" ON "products"("rentalAssetId");

ALTER TABLE "products" ADD CONSTRAINT "products_rentalAssetId_fkey" FOREIGN KEY ("rentalAssetId") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
