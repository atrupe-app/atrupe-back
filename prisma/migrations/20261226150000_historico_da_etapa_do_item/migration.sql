-- Gerenciador simplificado do LITE (26/12/2026): o histórico das ações na
-- etapa do item. Quem acessa cada setor vem dos gerenciadores de produção,
-- que já existem (production_managers e production_manager_users)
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
