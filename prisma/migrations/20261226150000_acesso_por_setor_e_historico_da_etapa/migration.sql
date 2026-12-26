-- Gerenciador simplificado do LITE (26/12/2026): quem acessa cada setor na
-- lista de trabalhos, e o histórico das ações na etapa do item
CREATE TABLE "sector_accesses" (
    "id" TEXT NOT NULL,
    "sectorId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sector_accesses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sector_accesses_sectorId_employeeId_key" ON "sector_accesses"("sectorId", "employeeId");
CREATE INDEX "sector_accesses_employeeId_idx" ON "sector_accesses"("employeeId");

ALTER TABLE "sector_accesses" ADD CONSTRAINT "sector_accesses_sectorId_fkey" FOREIGN KEY ("sectorId") REFERENCES "sectors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "sector_accesses" ADD CONSTRAINT "sector_accesses_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "production_item_stage_history" (
    "id" TEXT NOT NULL,
    "itemStageId" TEXT NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "notes" TEXT,
    "byId" TEXT,
    "byName" TEXT,
    "grouped" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "production_item_stage_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "production_item_stage_history_itemStageId_idx" ON "production_item_stage_history"("itemStageId");

ALTER TABLE "production_item_stage_history" ADD CONSTRAINT "production_item_stage_history_itemStageId_fkey" FOREIGN KEY ("itemStageId") REFERENCES "production_item_stages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
