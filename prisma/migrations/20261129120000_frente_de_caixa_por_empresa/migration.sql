-- A frente de caixa por CNPJ (LL-7; Maicol, 23 e 29/11/2026): cada frente
-- escolhe a empresa da conta pela qual vende e emite a NFC-e. Nulo = a
-- principal, que é o que vale para as frentes que já existem. Idempotente.

ALTER TABLE "cash_fronts" ADD COLUMN IF NOT EXISTS "subCompanyId" TEXT;
