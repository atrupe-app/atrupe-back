-- "Pagar mais de uma conta" na conciliação (31/12/2026): a linha do extrato
-- que baixa mais de uma conta guarda os lançamentos das outras contas. O da
-- primeira continua em "transactionId". Vazio nas linhas que já existem.
ALTER TABLE "bank_statement_lines" ADD COLUMN "extraTransactionIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
