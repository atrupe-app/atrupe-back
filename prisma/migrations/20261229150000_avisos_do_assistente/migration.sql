-- Avisos do assistente (29/12/2026): o que cada pessoa já viu, resolveu ou
-- adiou, e quem pediu o resumo da manhã por e-mail. Só tabelas novas.
CREATE TABLE "ai_notice_states" (
    "userId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "seenRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hiddenRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hiddenUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_notice_states_pkey" PRIMARY KEY ("userId","companyId","key")
);

CREATE TABLE "ai_morning_emails" (
    "userId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "lastSentOn" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_morning_emails_pkey" PRIMARY KEY ("userId","companyId")
);

CREATE INDEX "ai_notice_states_companyId_idx" ON "ai_notice_states"("companyId");

CREATE INDEX "ai_morning_emails_companyId_idx" ON "ai_morning_emails"("companyId");

ALTER TABLE "ai_notice_states" ADD CONSTRAINT "ai_notice_states_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_notice_states" ADD CONSTRAINT "ai_notice_states_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_morning_emails" ADD CONSTRAINT "ai_morning_emails_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_morning_emails" ADD CONSTRAINT "ai_morning_emails_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
