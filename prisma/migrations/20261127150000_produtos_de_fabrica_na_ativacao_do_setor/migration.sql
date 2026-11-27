-- Os setores da conta nova nascem inativos e sem produtos; na primeira
-- ativação, a empresa escolhe os produtos de fábrica do setor (Maicol,
-- 27/11/2026). As contas que já existem não mudam: os setores delas ficam
-- marcados como "lista já oferecida" e nunca veem a lista.
ALTER TABLE "sectors" ADD COLUMN "baseName" TEXT;
ALTER TABLE "sectors" ADD COLUMN "baseProductsOfferedAt" TIMESTAMP(3);
UPDATE "sectors" SET "baseProductsOfferedAt" = NOW()
WHERE "baseProductsOfferedAt" IS NULL;
