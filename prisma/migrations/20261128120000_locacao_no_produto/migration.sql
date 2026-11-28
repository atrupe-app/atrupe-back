-- Locação no LITE (área 14; Maicol, 28/11/2026).
--
-- 1. Os campos do produto de locação: os dias do período (no produto sem
--    variação e em cada variação), o bem único e os dados do ponto.
-- 2. A chave `rental` entra no catálogo e liga no LITE e nos planos acima,
--    do mesmo jeito da chave dos Papéis (20261020140000): pula o plano que
--    já tem a linha e o plano em que o superadmin já decidiu a chave.
--    A empresa só vê a locação se ligar em O que a empresa faz.
-- Idempotente.

ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "rentalDays" INTEGER;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "rentalSingle" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "rentalSpot" JSONB;
ALTER TABLE "product_variations" ADD COLUMN IF NOT EXISTS "rentalDays" INTEGER;

INSERT INTO "features" (
  "id",
  "key",
  "name",
  "description",
  "category",
  "price",
  "isActive",
  "createdAt",
  "updatedAt"
)
VALUES (
  gen_random_uuid()::text,
  'rental',
  'Locação',
  'Produto de locação com períodos, reserva do bem único, cobrança mensal e contrato.',
  'products',
  0,
  true,
  NOW(),
  NOW()
)
ON CONFLICT ("key") DO NOTHING;

WITH "alvo" AS (
  SELECT
    p."id" AS "planId",
    p."planType"::text AS "planType",
    p."name" AS "planName",
    f."id" AS "featureId",
    f."name" AS "featureName"
  FROM "plans" p
  CROSS JOIN "features" f
  WHERE f."key" = 'rental'
    AND p."companyId" IS NULL
    AND p."planType"::text IN ('LITE', 'PRO', 'ELITE', 'FULL')
    AND NOT EXISTS (
      SELECT 1
      FROM "plan_features" pf
      WHERE pf."planId" = p."id"
        AND pf."featureId" = f."id"
    )
    AND NOT EXISTS (
      SELECT 1
      FROM "plan_config_history" h
      WHERE h."planId" = p."id"
        AND h."entityType" = 'PLAN_FEATURE'
        AND h."featureKey" = 'rental'
    )
),
"ligado" AS (
  INSERT INTO "plan_features" ("id", "planId", "featureId", "isActive", "createdAt")
  SELECT gen_random_uuid()::text, a."planId", a."featureId", true, NOW()
  FROM "alvo" a
  RETURNING "planId"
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
  'rental',
  'ENABLED',
  '"' || a."featureName" || '" incluído no plano ' || a."planName"
    || ' — Locação no LITE (Maicol, 28/11/2026)',
  jsonb_build_object(
    'before', jsonb_build_object('enabled', false),
    'after', jsonb_build_object('enabled', true)
  ),
  jsonb_build_object(
    'source', 'MIGRATION',
    'migration', '20261128120000_locacao_no_produto'
  ),
  'Migração 2026-11',
  NOW()
FROM "alvo" a
JOIN "ligado" l ON l."planId" = a."planId";
