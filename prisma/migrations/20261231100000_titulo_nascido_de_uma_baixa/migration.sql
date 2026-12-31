-- O título que nasce de uma baixa (a diferença no pagamento e a taxa da
-- operadora) guarda a parcela que o criou, para sair junto quando a baixa é
-- desfeita. Opcional: o título antigo e o lançado à mão ficam sem valor.
ALTER TABLE "receivables" ADD COLUMN "fromInstallmentId" TEXT;
ALTER TABLE "payables" ADD COLUMN "fromInstallmentId" TEXT;

CREATE INDEX "receivables_fromInstallmentId_idx" ON "receivables"("fromInstallmentId");
CREATE INDEX "payables_fromInstallmentId_idx" ON "payables"("fromInstallmentId");
