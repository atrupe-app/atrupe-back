-- O tipo de cadastro do patrimônio (Maicol, 23/12/2026)
CREATE TYPE "AssetRegisterType" AS ENUM ('COMMON', 'CNC', 'VISUAL_PRINTER', 'GRAPHIC_PRINTER', 'FINISHING', 'VEHICLE');

ALTER TABLE "assets" ADD COLUMN "registerType" "AssetRegisterType";

-- Os bens de antes: o tipo sai do que o bem já tem. A máquina por unidade
-- segue como impressora gráfica, para não perder a seção Impressão
UPDATE "assets" SET "registerType" = CASE
  WHEN "kind" = 'VEHICLES' THEN 'VEHICLE'
  WHEN NOT "detailed" THEN 'COMMON'
  WHEN "digitalPrint" IS NOT NULL OR "offset" IS NOT NULL OR "unit" = 'UN' THEN 'GRAPHIC_PRINTER'
  WHEN "unit" = 'M2' THEN 'VISUAL_PRINTER'
  ELSE 'CNC'
END::"AssetRegisterType";
