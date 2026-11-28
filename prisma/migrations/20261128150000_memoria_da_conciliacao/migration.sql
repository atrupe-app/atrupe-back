-- A memória da conciliação (área 11 §8.4, AC-2; Maicol, 28/11/2026): a cada
-- linha do extrato conciliada, o sistema guarda o texto do banco e o cliente
-- ou fornecedor do lançamento ("PIX JOAO SILVA" é o cliente João Silva Ltda).
-- Na próxima importação, o texto igual puxa o título dessa pessoa.
-- Idempotente.

CREATE TABLE IF NOT EXISTS "conciliation_memories" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "memoKey" TEXT NOT NULL,
  "party" TEXT NOT NULL,
  "partyName" TEXT,
  "hits" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3),
  CONSTRAINT "conciliation_memories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "conciliation_memories_companyId_memoKey_key"
  ON "conciliation_memories" ("companyId", "memoKey");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'conciliation_memories_companyId_fkey'
  ) THEN
    ALTER TABLE "conciliation_memories"
      ADD CONSTRAINT "conciliation_memories_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Por que a linha foi reconhecida, para a tela dizer: MEMORY (o texto do
-- banco já conciliado antes) ou NAME (o nome parecido); nulo, só valor e data
ALTER TABLE "bank_statement_lines" ADD COLUMN IF NOT EXISTS "matchReason" TEXT;
