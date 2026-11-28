-- Locação no item do orçamento (área 14; Maicol, 28/11/2026): o início, o
-- fim calculado pelos dias do período e os dias como foram vendidos. Não há
-- cobrança própria da locação: valem as condições de pagamento do orçamento
-- (Maicol, 28/11/2026). O índice serve à conferência da reserva do bem
-- único. Idempotente.

ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalStart" TIMESTAMP(3);
ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalEnd" TIMESTAMP(3);
ALTER TABLE "quotation_products" ADD COLUMN IF NOT EXISTS "rentalDays" INTEGER;

CREATE INDEX IF NOT EXISTS "quotation_products_productId_rentalStart_idx"
  ON "quotation_products" ("productId", "rentalStart");
