-- Gráfica e locação são habilitadas na empresa, fora dos setores (Maicol,
-- 27/11/2026): quem não habilita não vê papel nem locação em tela nenhuma.
ALTER TABLE "companies" ADD COLUMN "worksWithQuickPrint" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "companies" ADD COLUMN "worksWithOffset" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "companies" ADD COLUMN "worksWithRental" BOOLEAN NOT NULL DEFAULT false;

-- As contas que já usam papel continuam com ele: produto de gráfica, papel
-- na variação, papel cadastrado (gramatura ou formato da folha) ou setor com
-- sangria, folhas de acerto ou a produção de gráfica marcada.
UPDATE "companies" c SET "worksWithQuickPrint" = true
WHERE EXISTS (
        SELECT 1 FROM "products" p
        WHERE p."companyId" = c."id" AND p."structure" IN ('SHEET', 'OFFSET'))
   OR EXISTS (
        SELECT 1 FROM "product_variations" v
        JOIN "products" p ON p."id" = v."productId"
        WHERE p."companyId" = c."id" AND v."paperId" IS NOT NULL)
   OR EXISTS (
        SELECT 1 FROM "materials" m
        WHERE m."companyId" = c."id"
          AND (m."grammage" IS NOT NULL OR m."sheetFormat" IS NOT NULL))
   OR EXISTS (
        SELECT 1 FROM "sectors" s
        WHERE s."companyId" = c."id"
          AND (s."bleedMm" IS NOT NULL OR s."setupSheets" IS NOT NULL
               OR s."productions" && ARRAY['grafica_rapida', 'offset']));

UPDATE "companies" c SET "worksWithOffset" = true
WHERE EXISTS (
        SELECT 1 FROM "products" p
        WHERE p."companyId" = c."id" AND p."structure" = 'OFFSET')
   OR EXISTS (
        SELECT 1 FROM "sectors" s
        WHERE s."companyId" = c."id" AND 'offset' = ANY(s."productions"));

UPDATE "companies" c SET "worksWithRental" = true
WHERE EXISTS (
        SELECT 1 FROM "products" p
        WHERE p."companyId" = c."id" AND p."structure" = 'RENTAL')
   OR EXISTS (
        SELECT 1 FROM "sectors" s
        WHERE s."companyId" = c."id" AND 'locacao' = ANY(s."productions"));
