-- A meta mensal de vendas de cada vendedor (Maicol, 01/12/2026). Sem linha,
-- o painel usa o resultado do próprio vendedor como base. Idempotente.

CREATE TABLE IF NOT EXISTS "sales_goals" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_goals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sales_goals_employeeId_key" ON "sales_goals"("employeeId");
CREATE INDEX IF NOT EXISTS "sales_goals_companyId_idx" ON "sales_goals"("companyId");

DO $$ BEGIN
  ALTER TABLE "sales_goals" ADD CONSTRAINT "sales_goals_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "sales_goals" ADD CONSTRAINT "sales_goals_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
