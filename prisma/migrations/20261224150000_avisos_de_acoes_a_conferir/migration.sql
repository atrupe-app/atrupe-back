-- A resposta do administrador a cada aviso de ação a conferir (24/12/2026)
CREATE TABLE "suspicious_action_reviews" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "alertKey" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "reviewedById" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suspicious_action_reviews_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "suspicious_action_reviews_companyId_alertKey_key" ON "suspicious_action_reviews"("companyId", "alertKey");

ALTER TABLE "suspicious_action_reviews" ADD CONSTRAINT "suspicious_action_reviews_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
