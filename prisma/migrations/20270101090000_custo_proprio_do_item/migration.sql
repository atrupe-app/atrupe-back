-- O custo do item sem composição que tem custo no cadastro (01/01/2027):
-- produto terceirizado (custo do fornecedor) e material de venda direta.
-- Gravado na aprovação da venda; nulo nas vendas anteriores e em digitação.
ALTER TABLE "quotation_products" ADD COLUMN "ownCost" INTEGER;
