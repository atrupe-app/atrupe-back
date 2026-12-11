-- A venda rápida passa a vir desligada (Maicol, 11/12/2026): é recurso de
-- poucos. A empresa configura (cliente padrão, série) e liga em
-- Configurações › Vendas › Venda rápida.
--
-- Quem já usa não perde: a empresa sem configuração salva que já criou alguma
-- venda rápida ganha a configuração ligada, como estava.
INSERT INTO "quick_sale_settings" ("id", "companyId", "enabled", "updatedAt")
SELECT gen_random_uuid()::text, q."companyId", true, NOW()
FROM "quotations" q
WHERE q."quickSale" = true
  AND NOT EXISTS (
    SELECT 1 FROM "quick_sale_settings" s WHERE s."companyId" = q."companyId"
  )
GROUP BY q."companyId";

ALTER TABLE "quick_sale_settings" ALTER COLUMN "enabled" SET DEFAULT false;
