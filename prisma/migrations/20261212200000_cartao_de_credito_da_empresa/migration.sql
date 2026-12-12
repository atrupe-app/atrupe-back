-- CX-7: o cartão de crédito da empresa é um tipo de conta
ALTER TYPE "BankAccountKind" ADD VALUE IF NOT EXISTS 'CREDIT';

ALTER TABLE "bank_accounts" ADD COLUMN IF NOT EXISTS "creditLimit" INTEGER;

-- A memória da conciliação passa a lembrar a categoria (a pessoa pode ficar vazia)
ALTER TABLE "conciliation_memories" ALTER COLUMN "party" DROP NOT NULL;
ALTER TABLE "conciliation_memories" ADD COLUMN IF NOT EXISTS "natureId" TEXT;
ALTER TABLE "conciliation_memories" ADD COLUMN IF NOT EXISTS "subCategoryId" TEXT;

CREATE TABLE IF NOT EXISTS "credit_card_invoices" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "closingDate" DATE NOT NULL,
    "dueDate" DATE NOT NULL,
    "nextClosingDate" DATE,
    "previousBalance" INTEGER NOT NULL,
    "payments" INTEGER NOT NULL,
    "charges" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "minimumPayment" INTEGER,
    "issuer" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "fileName" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedByName" TEXT,
    CONSTRAINT "credit_card_invoices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "credit_card_invoices_bankAccountId_closingDate_key" ON "credit_card_invoices"("bankAccountId", "closingDate");
CREATE INDEX IF NOT EXISTS "credit_card_invoices_companyId_idx" ON "credit_card_invoices"("companyId");

ALTER TABLE "credit_card_invoices" ADD CONSTRAINT "credit_card_invoices_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "credit_card_invoices" ADD CONSTRAINT "credit_card_invoices_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
