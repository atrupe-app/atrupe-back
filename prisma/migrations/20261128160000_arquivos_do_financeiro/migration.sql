-- Os arquivos do financeiro (ARQ-1; Maicol, 27 e 28/11/2026): boleto, nota e
-- comprovante anexados à conta a pagar ou a receber, com quem subiu e
-- quando, no mesmo armazenamento dos arquivos da O.S. Do LITE em diante.
-- Idempotente.

CREATE TABLE IF NOT EXISTS "financial_files" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "entryId" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "mime" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  "uploadedById" TEXT,
  "uploadedBy" TEXT NOT NULL,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_files_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "financial_files_kind_entryId_idx"
  ON "financial_files" ("kind", "entryId");
CREATE INDEX IF NOT EXISTS "financial_files_companyId_idx"
  ON "financial_files" ("companyId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'financial_files_companyId_fkey'
  ) THEN
    ALTER TABLE "financial_files"
      ADD CONSTRAINT "financial_files_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
