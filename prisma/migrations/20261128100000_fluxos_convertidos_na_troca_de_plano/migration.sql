-- A troca do LITE para o PRO converte o fluxo de todos os produtos em
-- composição em montagem (Maicol, 28/11/2026). A marca guarda quando rodou.
ALTER TABLE "companies" ADD COLUMN "flowsConvertedAt" TIMESTAMP(3);

-- As contas que já existem permanecem como estão: quem já tem alguma
-- composição cadastrada já está no PRO e não é convertido de novo.
UPDATE "companies" c
SET "flowsConvertedAt" = CURRENT_TIMESTAMP
WHERE EXISTS (
  SELECT 1 FROM "product_assemblies" a
  WHERE a."companyId" = c."id" AND a."productId" IS NOT NULL
);
