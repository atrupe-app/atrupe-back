-- A venda guarda o percentual de comissão do vendedor no dia da aprovação
-- (Maicol, 31/12/2026): mudar o percentual do perfil vale para as vendas
-- seguintes, e as comissões passadas não mudam. Coluna opcional: o código
-- que não a conhece segue gravando, e a venda sem o valor usa o do perfil.
ALTER TABLE "orders" ADD COLUMN "sellerCommissionPercent" DOUBLE PRECISION;

-- As vendas que já existem ficam com o percentual de hoje do perfil do
-- vendedor: é o que os relatórios mostravam até aqui.
UPDATE "orders" AS o
SET "sellerCommissionPercent" = sp."commission"
FROM "quotations" q
JOIN "employees" e ON e."id" = q."sellerId"
JOIN "seller_profile" sp ON sp."id" = e."sellerProfileId"
WHERE q."id" = o."quotationId"
  AND sp."commission" IS NOT NULL;
