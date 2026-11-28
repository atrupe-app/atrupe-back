-- Locação no item do orçamento (área 14; Maicol, 28/11/2026): o início, o
-- fim calculado pelos dias do período, os dias como foram vendidos e a
-- cobrança mensal (LC-12). O índice serve à conferência da reserva do bem
-- único. Idempotente.

ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalStart" TIMESTAMP(3);
ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalEnd" TIMESTAMP(3);
ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalDays" INTEGER;
ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalMonthly" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "quotation_products_productId_rentalStart_idx"
  ON "quotation_products" ("productId", "rentalStart");
