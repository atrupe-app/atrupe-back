-- O lançamento com plano de contas feito fora do fluxo (o "Lançar no sistema"
-- da conciliação e o ajuste do controle de caixa) vira conta a pagar ou a
-- receber já paga, dona do lançamento. O saldo não muda: o lançamento é o
-- mesmo; ele só passa a aparecer no fluxo, em A pagar, A receber e nos
-- relatórios.

CREATE TEMP TABLE "_soltos" ON COMMIT DROP AS
SELECT
  t."id" AS "transactionId",
  ba."companyId",
  t."type",
  t."amount",
  -- O ajuste vale no dia do caixa; o da conciliação, no dia do extrato
  CASE
    WHEN t."kind" = 'ADJUSTMENT'
      THEN COALESCE(t."operationDate", t."transactionDate")
    ELSE COALESCE(t."transactionDate", t."operationDate")
  END AS "date",
  t."bankAccountId",
  t."natureId",
  t."subCategoryId",
  t."paymentConditionId",
  CASE
    WHEN t."kind" = 'ADJUSTMENT'
      THEN COALESCE(t."description", 'Ajuste') ||
        COALESCE(' · ' || NULLIF(t."reason", ''), '')
    ELSE COALESCE(NULLIF(t."description", ''), 'Lançamento do extrato')
  END AS "description",
  l."id" AS "lineId",
  gen_random_uuid()::text AS "titleId",
  gen_random_uuid()::text AS "installmentId"
FROM "transactions" t
JOIN "bank_accounts" ba ON ba."id" = t."bankAccountId"
LEFT JOIN "bank_statement_lines" l
  ON l."transactionId" = t."id" AND l."status" = 'CREATED'
WHERE t."type" IN ('INCOME', 'OUTCOME')
  AND t."natureId" IS NOT NULL
  AND t."subCategoryId" IS NOT NULL
  AND (l."id" IS NOT NULL OR t."kind" = 'ADJUSTMENT')
  AND NOT EXISTS (
    SELECT 1 FROM "payable_installments" pi WHERE pi."transactionId" = t."id"
  )
  AND NOT EXISTS (
    SELECT 1 FROM "receivable_installments" ri WHERE ri."transactionId" = t."id"
  );

-- Saídas: conta a pagar paga
INSERT INTO "payables" (
  "id", "status", "companyId", "description", "referenceDate", "natureId",
  "subCategoryId", "totalAmount", "totalValue", "installmentQty",
  "expenseSource"
)
SELECT "titleId", 'PAID', "companyId", "description", "date", "natureId",
  "subCategoryId", "amount", "amount", 1, 'OTHER'
FROM "_soltos" WHERE "type" = 'OUTCOME';

INSERT INTO "payable_installments" (
  "id", "payableId", "installmentNumber", "dueDate", "amount", "paidAmount",
  "status", "paidDate", "paymentConditionId", "bankAccountId", "transactionId"
)
SELECT "installmentId", "titleId", 1, "date", "amount", "amount", 'PAID',
  "date", "paymentConditionId", "bankAccountId", "transactionId"
FROM "_soltos" WHERE "type" = 'OUTCOME';

-- Entradas: conta a receber recebida
INSERT INTO "receivables" (
  "id", "status", "companyId", "description", "referenceDate", "natureId",
  "subCategoryId", "totalAmount", "totalValue", "installmentQty"
)
SELECT "titleId", 'PAID', "companyId", "description", "date", "natureId",
  "subCategoryId", "amount", "amount", 1
FROM "_soltos" WHERE "type" = 'INCOME';

INSERT INTO "receivable_installments" (
  "id", "receivableId", "installmentNumber", "dueDate", "amount",
  "paidAmount", "status", "paidDate", "paymentConditionId", "bankAccountId",
  "transactionId"
)
SELECT "installmentId", "titleId", 1, "date", "amount", "amount", 'PAID',
  "date", "paymentConditionId", "bankAccountId", "transactionId"
FROM "_soltos" WHERE "type" = 'INCOME';

-- A linha do extrato aponta para a parcela, como as casadas
UPDATE "bank_statement_lines" l
SET "payableInstallmentId" = s."installmentId"
FROM "_soltos" s
WHERE l."id" = s."lineId" AND s."type" = 'OUTCOME';

UPDATE "bank_statement_lines" l
SET "receivableInstallmentId" = s."installmentId"
FROM "_soltos" s
WHERE l."id" = s."lineId" AND s."type" = 'INCOME';
