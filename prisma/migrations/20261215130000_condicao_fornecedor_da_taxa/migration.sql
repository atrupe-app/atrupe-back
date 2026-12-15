-- A condição de pagamento guarda o fornecedor que fica com a taxa (a
-- operadora de cartão). Na compensação do recebimento provisionado, a taxa
-- vira despesa no nome dele (Maicol, 15/12/2026). Coluna opcional.
ALTER TABLE "payment_conditions" ADD COLUMN "feeSupplierId" TEXT;

ALTER TABLE "payment_conditions" ADD CONSTRAINT "payment_conditions_feeSupplierId_fkey" FOREIGN KEY ("feeSupplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
