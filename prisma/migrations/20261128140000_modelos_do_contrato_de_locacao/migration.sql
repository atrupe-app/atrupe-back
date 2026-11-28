-- Os modelos do contrato de locação (LC-15, área 14; Maicol, 28/11/2026):
-- as cláusulas que a empresa edita. Os dois modelos padrão nascem na
-- primeira vez que a empresa abre o contrato. Idempotente.

CREATE TABLE IF NOT EXISTS "rental_contract_models" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "clauses" JSONB NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3),
  CONSTRAINT "rental_contract_models_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rental_contract_models_companyId_idx"
  ON "rental_contract_models" ("companyId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rental_contract_models_companyId_fkey'
  ) THEN
    ALTER TABLE "rental_contract_models"
      ADD CONSTRAINT "rental_contract_models_companyId_fkey"
      FOREIGN KEY ("companyId") REFERENCES "companies"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
