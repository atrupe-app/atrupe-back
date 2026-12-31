-- Os setores prontos passam a ter o jeito certo de vender (31/12/2026); antes
-- todos nasciam "por hora". Nas empresas que já existem muda só o setor que
-- ninguém ajustou: ainda "por hora", sem custo nem venda da hora informados
-- e sem a mão de obra em nenhuma composição ou processo. Assim nenhum custo
-- ou preço já montado se altera.
UPDATE "sectors" AS s
SET "saleUnit" = CASE COALESCE(s."baseName", s."name")
  WHEN 'Impressão' THEN 'M2'::"SectorSaleUnit"
  WHEN 'Gráfica Rápida' THEN 'UN'::"SectorSaleUnit"
  WHEN 'Locação de Painéis' THEN 'UN'::"SectorSaleUnit"
  WHEN 'Frota' THEN 'KM'::"SectorSaleUnit"
  WHEN 'CNC' THEN 'MACHINE_HOUR'::"SectorSaleUnit"
END
WHERE COALESCE(s."baseName", s."name") IN
    ('Impressão', 'Gráfica Rápida', 'Locação de Painéis', 'Frota', 'CNC')
  AND s."saleUnit" = 'HOUR'
  AND s."hourCost" IS NULL
  AND s."hourSale" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "assembly_line_options" o
    WHERE o."resourceId" = 'labor:' || s."id"
  );

-- O Almoxarifado passa a administrativo, com a mesma cautela: só onde ele não
-- tem gente, patrimônio nem parte na distribuição, porque aí o custo dele
-- mudaria o dos outros setores.
UPDATE "sectors" AS s
SET "nature" = 'ADMINISTRATIVE'
WHERE COALESCE(s."baseName", s."name") = 'Almoxarifado'
  AND s."nature" = 'PRODUCTIVE'
  AND s."distributionPercentage" = 0
  AND s."hourCost" IS NULL
  AND s."hourSale" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "employees" e WHERE e."sectorId" = s."id")
  AND NOT EXISTS (SELECT 1 FROM "assets" a WHERE a."sectorId" = s."id")
  AND NOT EXISTS (
    SELECT 1 FROM "assembly_line_options" o
    WHERE o."resourceId" = 'labor:' || s."id"
  );
