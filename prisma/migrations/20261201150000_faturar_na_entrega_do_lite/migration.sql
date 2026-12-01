-- Faturar na entrega passa a ser do LITE (Maicol, 01/12/2026). O START fatura
-- só no pedido. O LITE ganha a série em que o vendedor define, na venda, se
-- fatura no pedido ou na entrega.
--
-- 1. Valor novo no tipo de faturamento: a série "O vendedor define na venda".
--    O orçamento nunca guarda este valor: guarda a escolha (ON_ORDER ou
--    ON_DELIVERY).
-- 2. A chave `can_bill_on_delivery_and_checkout` sai do TRIAL (que começa com
--    o que o START tem) e do START. Do LITE em diante fica como está.
--    Só os planos globais; cada plano desligado ganha a sua linha no
--    histórico, com metadata.source = 'MIGRATION'. Idempotente.
--
-- As séries que já estão em "Faturar na entrega" numa conta do START não são
-- alteradas: sem o recurso, o orçamento novo delas nasce "Faturar no pedido"
-- (regra no código, series-billing.ts).

ALTER TYPE "BiilingKind" ADD VALUE IF NOT EXISTS 'SELLER_CHOICE';

WITH "alvo" AS (
  SELECT
    pf."id" AS "planFeatureId",
    p."id" AS "planId",
    p."planType"::text AS "planType",
    p."name" AS "planName",
    f."name" AS "featureName"
  FROM "plan_features" pf
  JOIN "plans" p ON p."id" = pf."planId"
  JOIN "features" f ON f."id" = pf."featureId"
  WHERE f."key" = 'can_bill_on_delivery_and_checkout'
    AND p."companyId" IS NULL
    AND p."planType"::text IN ('TRIAL', 'START')
    AND pf."isActive" = true
),
"desligado" AS (
  UPDATE "plan_features" pf
  SET "isActive" = false
  FROM "alvo" a
  WHERE pf."id" = a."planFeatureId"
  RETURNING pf."planId"
)
INSERT INTO "plan_config_history" (
  "id",
  "entityType",
  "planId",
  "planType",
  "featureKey",
  "action",
  "description",
  "changes",
  "metadata",
  "createdByName",
  "createdAt"
)
SELECT
  gen_random_uuid()::text,
  'PLAN_FEATURE',
  a."planId",
  a."planType",
  'can_bill_on_delivery_and_checkout',
  'DISABLED',
  '"' || a."featureName" || '" retirado do plano ' || a."planName"
    || ' — faturar na entrega passa a ser do LITE (Maicol, 01/12/2026)',
  jsonb_build_object(
    'before', jsonb_build_object('enabled', true),
    'after', jsonb_build_object('enabled', false)
  ),
  jsonb_build_object(
    'source', 'MIGRATION',
    'migration', '20261201150000_faturar_na_entrega_do_lite'
  ),
  'Migração 2026-12',
  NOW()
FROM "alvo" a
JOIN "desligado" d ON d."planId" = a."planId";
