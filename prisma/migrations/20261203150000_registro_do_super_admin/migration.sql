-- O Super Admin com nível (Dono ou Equipe) e o registro do que cada um faz
-- (super-admin-atendimentos-e-usuarios.md §B, 03/12/2026). O nível só
-- identifica por enquanto; as limitações da Equipe vêm depois.
CREATE TYPE "SystemRole" AS ENUM ('OWNER', 'STAFF');

ALTER TABLE "user_roles" ADD COLUMN "systemRole" "SystemRole";

CREATE TABLE "system_admin_audit_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "userName" TEXT,
    "systemRole" "SystemRole",
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "companyId" TEXT,
    "params" JSONB,
    "query" JSONB,
    "body" JSONB,
    "status" INTEGER,
    "ip" TEXT,
    "userAgent" TEXT,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "system_admin_audit_logs_createdAt_idx" ON "system_admin_audit_logs"("createdAt");
CREATE INDEX "system_admin_audit_logs_userId_idx" ON "system_admin_audit_logs"("userId");
CREATE INDEX "system_admin_audit_logs_companyId_idx" ON "system_admin_audit_logs"("companyId");
