-- Bloqueio por leitura automatizada (seguranca.md, SEG-4), decisão do Maicol
-- em 14/12/2026: não existe bloqueio definitivo. Todo bloqueio pode ser
-- liberado pelo Super Admin, e fica registrado. Quem não deve voltar vai para
-- a lista negra: a empresa não acessa, e um cadastro novo com o mesmo e-mail
-- ou o mesmo celular é recusado.
CREATE TABLE "access_blacklist" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "companyId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "note" TEXT,
    "removedAt" TIMESTAMP(3),
    "removedById" TEXT,

    CONSTRAINT "access_blacklist_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "access_blacklist_companyId_removedAt_idx" ON "access_blacklist"("companyId", "removedAt");

-- A coluna "definitive" de access_blocks fica, sem uso: os bloqueios marcados
-- como definitivos passam a ser liberados como os outros.
