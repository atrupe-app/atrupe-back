-- A origem do cadastro de teste (Maicol, 17/12/2026): de qual anúncio ou canal
-- a pessoa veio. Fica no cadastro incompleto desde o primeiro passo e é
-- copiada para a empresa quando a conta nasce. Só colunas opcionais: as
-- contas e os cadastros que já existem ficam com a origem vazia.
ALTER TABLE "mail_verifications"
  ADD COLUMN "originFirst" JSONB,
  ADD COLUMN "originLast" JSONB,
  ADD COLUMN "originSource" TEXT,
  ADD COLUMN "originCampaign" TEXT;

CREATE INDEX "mail_verifications_originSource_idx" ON "mail_verifications"("originSource");

ALTER TABLE "companies"
  ADD COLUMN "signupOriginFirst" JSONB,
  ADD COLUMN "signupOriginLast" JSONB,
  ADD COLUMN "signupOriginSource" TEXT,
  ADD COLUMN "signupOriginCampaign" TEXT;

CREATE INDEX "companies_signupOriginSource_idx" ON "companies"("signupOriginSource");

-- As contas que já tinham a origem do próprio link do cadastro (utm_source no
-- usuário que criou a conta) aparecem na coluna nova. Só preenche as colunas
-- criadas acima; nada do que já existia é alterado.
UPDATE "companies" c
SET
  "signupOriginSource" = LEFT(LOWER(TRIM(u."signupUtm"->>'utm_source')), 150),
  "signupOriginCampaign" = NULLIF(LEFT(TRIM(COALESCE(u."signupUtm"->>'utm_campaign', '')), 150), '')
FROM "users" u
WHERE u."id" = c."ownerUserId"
  AND jsonb_typeof(u."signupUtm") = 'object'
  AND TRIM(COALESCE(u."signupUtm"->>'utm_source', '')) <> '';
