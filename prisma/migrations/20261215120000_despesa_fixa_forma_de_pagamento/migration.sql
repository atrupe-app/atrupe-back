-- A despesa fixa guarda a forma de pagamento, e o lançamento dela nasce com
-- essa forma (Maicol, 15/12/2026). Antes o lançamento nascia sem forma, e o
-- "Editar parcelas" não salvava até ela ser preenchida. Coluna opcional: as
-- despesas fixas que já existem ficam sem, até serem editadas.
ALTER TABLE "scheduled_expenses" ADD COLUMN "paymentConditionId" TEXT;

ALTER TABLE "scheduled_expenses" ADD CONSTRAINT "scheduled_expenses_paymentConditionId_fkey" FOREIGN KEY ("paymentConditionId") REFERENCES "payment_conditions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
