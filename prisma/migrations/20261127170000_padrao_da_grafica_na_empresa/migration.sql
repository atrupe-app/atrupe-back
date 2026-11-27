-- A sangria e as folhas de acerto padrão saem do setor e passam para a
-- empresa (Maicol, 27/11/2026): a gráfica é ligada na empresa, fora dos
-- setores. O produto continua podendo ter os valores dele.
ALTER TABLE "companies" ADD COLUMN "printBleedMm" DOUBLE PRECISION;
ALTER TABLE "companies" ADD COLUMN "printSetupSheets" INTEGER;

-- O valor da empresa: o do setor com mais produtos de gráfica; no empate,
-- o primeiro pelo nome.
UPDATE "companies" c SET "printBleedMm" = (
  SELECT s."bleedMm" FROM "sectors" s
  WHERE s."companyId" = c."id" AND s."bleedMm" IS NOT NULL
  ORDER BY (
    SELECT COUNT(*) FROM "products" p
    WHERE p."sectorId" = s."id" AND p."structure" IN ('SHEET', 'OFFSET')
  ) DESC, s."name"
  LIMIT 1);
UPDATE "companies" c SET "printSetupSheets" = (
  SELECT s."setupSheets" FROM "sectors" s
  WHERE s."companyId" = c."id" AND s."setupSheets" IS NOT NULL
  ORDER BY (
    SELECT COUNT(*) FROM "products" p
    WHERE p."sectorId" = s."id" AND p."structure" IN ('SHEET', 'OFFSET')
  ) DESC, s."name"
  LIMIT 1);

-- Nenhuma contagem muda: o produto que conta folhas (de gráfica ou com papel
-- na variação) e usava o valor do setor guarda esse valor quando ele é
-- diferente do da empresa.
UPDATE "products" p SET "bleedMm" = COALESCE(s."bleedMm", 2)
FROM "sectors" s, "companies" c
WHERE s."id" = p."sectorId" AND c."id" = p."companyId"
  AND p."bleedMm" IS NULL
  AND COALESCE(s."bleedMm", 2) <> COALESCE(c."printBleedMm", 2)
  AND (p."structure" IN ('SHEET', 'OFFSET') OR EXISTS (
        SELECT 1 FROM "product_variations" v
        WHERE v."productId" = p."id" AND v."paperId" IS NOT NULL));
UPDATE "products" p SET "setupSheets" = COALESCE(s."setupSheets", 0)
FROM "sectors" s, "companies" c
WHERE s."id" = p."sectorId" AND c."id" = p."companyId"
  AND p."setupSheets" IS NULL
  AND COALESCE(s."setupSheets", 0) <> COALESCE(c."printSetupSheets", 0)
  AND (p."structure" IN ('SHEET', 'OFFSET') OR EXISTS (
        SELECT 1 FROM "product_variations" v
        WHERE v."productId" = p."id" AND v."paperId" IS NOT NULL));
