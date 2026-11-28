-- Separar por CNPJ (LL-1; Maicol, 20 e 23/11 e 28/11/2026): a conta a pagar,
-- a conta a receber e a conta bancária guardam a empresa (o CNPJ) da conta.
-- Nulo = a empresa padrão, a principal: é o que vale para tudo o que já
-- existe. O título de uma venda herda a empresa da venda, sem precisar do
-- campo. Idempotente.

ALTER TABLE "receivables" ADD COLUMN IF NOT EXISTS "subCompanyId" TEXT;
ALTER TABLE "payables" ADD COLUMN IF NOT EXISTS "subCompanyId" TEXT;
ALTER TABLE "bank_accounts" ADD COLUMN IF NOT EXISTS "subCompanyId" TEXT;

CREATE INDEX IF NOT EXISTS "receivables_companyId_subCompanyId_idx"
  ON "receivables" ("companyId", "subCompanyId");
CREATE INDEX IF NOT EXISTS "payables_companyId_subCompanyId_idx"
  ON "payables" ("companyId", "subCompanyId");
