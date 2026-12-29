-- O grupo de máquinas com configuração produtiva responde por modo de
-- trabalho (18/12/2026): "Impressoras · Print colorido" e "· Print preto".
-- O preço de cada modo fica no grupo. Coluna nova e nula: os grupos que
-- existem (veículos, sem configuração) continuam como estão.
ALTER TABLE "asset_groups" ADD COLUMN "modePrices" JSONB;
