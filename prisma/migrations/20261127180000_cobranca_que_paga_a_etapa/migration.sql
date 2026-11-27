-- A etapa da composição aponta para a cobrança do produto que a paga
-- (Maicol, 27/11/2026): a etapa que vem de uma etapa de cobrança do LITE
-- nasce ligada a ela. Nulo na etapa que não é cobrada.
ALTER TABLE "assembly_blocks" ADD COLUMN "chargeItemId" TEXT;
ALTER TABLE "assembly_blocks"
  ADD CONSTRAINT "assembly_blocks_chargeItemId_fkey"
  FOREIGN KEY ("chargeItemId") REFERENCES "product_items"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
