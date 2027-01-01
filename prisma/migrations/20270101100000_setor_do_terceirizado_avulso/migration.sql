-- O setor da venda do terceirizado avulso (01/01/2027), como no legado: para
-- onde a venda e o custo dele vão no resultado por setor. Nulo nas linhas
-- que já existem.
ALTER TABLE "quotation_item_lines" ADD COLUMN "sectorId" TEXT;

ALTER TABLE "quotation_item_lines" ADD CONSTRAINT "quotation_item_lines_sectorId_fkey" FOREIGN KEY ("sectorId") REFERENCES "sectors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
