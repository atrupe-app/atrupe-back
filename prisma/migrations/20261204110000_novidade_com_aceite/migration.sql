-- A novidade com aceite do administrador (04/12/2026): a caixa de aviso ao
-- abrir o sistema, com a lista do que muda e, quando anexado, o contrato novo
-- que a empresa aceita junto. O aceite fica por empresa.
ALTER TABLE "release_notes" ADD COLUMN "requiresAcceptance" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "release_notes" ADD COLUMN "contractId" TEXT;
ALTER TABLE "release_notes" ADD COLUMN "contractSummary" TEXT;
ALTER TABLE "release_notes" ADD COLUMN "movesToNewVersion" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "release_notes" ADD CONSTRAINT "release_notes_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "release_note_acceptances" (
    "id" TEXT NOT NULL,
    "releaseNoteId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "userEmail" TEXT NOT NULL,
    "contractAcceptanceId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "release_note_acceptances_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "release_note_acceptances_releaseNoteId_companyId_key" ON "release_note_acceptances"("releaseNoteId", "companyId");
CREATE INDEX "release_note_acceptances_companyId_idx" ON "release_note_acceptances"("companyId");
ALTER TABLE "release_note_acceptances" ADD CONSTRAINT "release_note_acceptances_releaseNoteId_fkey" FOREIGN KEY ("releaseNoteId") REFERENCES "release_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
