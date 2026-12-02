-- Bloqueio por acesso automatizado (seguranca.md, SEG-4, 02/12/2026)
CREATE TABLE IF NOT EXISTS "access_blocks" (
    "id" TEXT NOT NULL,
    "companyId" TEXT,
    "userId" TEXT,
    "signal" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releasedById" TEXT,
    "releaseNote" TEXT,
    CONSTRAINT "access_blocks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "access_blocks_userId_releasedAt_idx" ON "access_blocks"("userId", "releasedAt");
CREATE INDEX IF NOT EXISTS "access_blocks_companyId_releasedAt_idx" ON "access_blocks"("companyId", "releasedAt");

CREATE TABLE IF NOT EXISTS "access_signals" (
    "id" TEXT NOT NULL,
    "companyId" TEXT,
    "userId" TEXT,
    "signal" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "path" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "access_signals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "access_signals_createdAt_idx" ON "access_signals"("createdAt");
CREATE INDEX IF NOT EXISTS "access_signals_companyId_createdAt_idx" ON "access_signals"("companyId", "createdAt");
