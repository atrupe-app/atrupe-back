-- O último acesso da empresa, guardado na conta: o registro de atividade
-- (user_activities) é apagado depois de 7 dias, e a lista de contas do Super
-- Admin precisa da data para mostrar e ordenar.
ALTER TABLE "companies" ADD COLUMN "lastAccessAt" TIMESTAMP(3);

CREATE INDEX "companies_lastAccessAt_idx" ON "companies"("lastAccessAt");

-- O que ainda existe no registro de atividade (os últimos 7 dias). O acesso
-- do Super Admin não conta. Só preenche a coluna nova: a "última atualização"
-- da conta fica como está.
UPDATE "companies" c
SET "lastAccessAt" = a."last"
FROM (
  SELECT ua."companyId", MAX(ua."lastActive") AS "last"
  FROM "user_activities" ua
  WHERE ua."companyId" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "user_roles" ur
      WHERE ur."userId" = ua."userId" AND ur."isSystemAdmin" = true
    )
  GROUP BY ua."companyId"
) a
WHERE a."companyId" = c."id";
