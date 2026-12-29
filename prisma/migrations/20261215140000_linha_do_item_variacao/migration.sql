-- A linha acrescentada dentro do item (o acabamento do LITE é um produto)
-- guarda a variação escolhida, para refazer o preço pela tabela dela quando
-- a quantidade do item muda (Maicol, 15/12/2026). Coluna opcional.
ALTER TABLE "quotation_item_lines" ADD COLUMN "variationId" TEXT;

ALTER TABLE "quotation_item_lines" ADD CONSTRAINT "quotation_item_lines_variationId_fkey" FOREIGN KEY ("variationId") REFERENCES "product_variations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
