-- O limite de crédito fica ligado só em quem já o usava: as empresas com
-- assinatura ativa no LITE ou acima (Maicol, 23/12/2026). As do START e do
-- teste gratuito nunca usaram o limite: ao subir para o LITE, começam com ele
-- desligado e ligam em Configurações › Financeiro › Limite de crédito padrão.
UPDATE "companies" c
SET "usesCreditLimit" = false
WHERE c."usesCreditLimit" = true
  AND NOT EXISTS (
    SELECT 1
    FROM "subscriptions" s
    JOIN "plans" p ON p."id" = s."plan_id"
    WHERE s."companyId" = c."id"
      AND s."status" = 'ACTIVE'
      AND p."planType" IN ('LITE', 'PRO', 'ELITE', 'FULL')
  );
