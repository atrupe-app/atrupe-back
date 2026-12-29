-- As máquinas que já têm a configuração de offset ficam com o tipo novo
UPDATE "assets" SET "registerType" = 'OFFSET_PRINTER' WHERE "offset" IS NOT NULL AND "digitalPrint" IS NULL;
