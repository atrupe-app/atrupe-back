-- Proteção do cadastro de teste (09/12/2026): a análise das contas suspeitas
-- de existir só para copiar o sistema, o aceite dos Termos de Uso do teste e
-- as telas abertas pelas contas em teste. Tabelas novas, sem tocar nas outras.

-- CreateEnum
CREATE TYPE "AccountReviewStatus" AS ENUM ('BLOCKED', 'RELEASED');

-- CreateTable
CREATE TABLE "account_reviews" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "status" "AccountReviewStatus" NOT NULL,
    "reasons" JSONB NOT NULL,
    "blockedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "decidedByName" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trial_signups" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailDomain" TEXT NOT NULL,
    "phoneDigits" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "automation" BOOLEAN NOT NULL DEFAULT false,
    "termsVersion" INTEGER NOT NULL,
    "termsSha256" TEXT NOT NULL,

    CONSTRAINT "trial_signups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trial_page_views" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "path" TEXT NOT NULL,

    CONSTRAINT "trial_page_views_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "account_reviews_companyId_key" ON "account_reviews"("companyId");

-- CreateIndex
CREATE INDEX "account_reviews_status_idx" ON "account_reviews"("status");

-- CreateIndex
CREATE INDEX "trial_signups_companyId_idx" ON "trial_signups"("companyId");

-- CreateIndex
CREATE INDEX "trial_signups_ipAddress_createdAt_idx" ON "trial_signups"("ipAddress", "createdAt");

-- CreateIndex
CREATE INDEX "trial_signups_phoneDigits_idx" ON "trial_signups"("phoneDigits");

-- CreateIndex
CREATE INDEX "trial_page_views_companyId_createdAt_idx" ON "trial_page_views"("companyId", "createdAt");

