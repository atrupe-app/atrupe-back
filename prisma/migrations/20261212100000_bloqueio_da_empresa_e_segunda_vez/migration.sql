-- Bloqueio por leitura automatizada (seguranca.md, SEG-4), decisão do Maicol
-- em 12/12/2026: o bloqueio é da empresa inteira; a primeira vez pode ser
-- liberada pelo Super Admin depois da justificativa; a segunda vez da mesma
-- empresa é definitiva.
ALTER TABLE "access_blocks" ADD COLUMN "definitive" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "access_blocks" ADD COLUMN "triggeredByUserId" TEXT;

-- A análise automática das contas em teste (09/12/2026) sai: as contas que
-- ela bloqueou sozinha são liberadas. O bloqueio feito à mão pelo Super Admin
-- (motivo MANUAL) continua.
UPDATE "account_reviews"
SET "status" = 'RELEASED',
    "releasedAt" = NOW(),
    "decidedByName" = 'Regra de 12/12/2026 (a análise automática saiu)',
    "updatedAt" = NOW()
WHERE "status" = 'BLOCKED'
  AND NOT ("reasons" @> '[{"code": "MANUAL"}]'::jsonb);
