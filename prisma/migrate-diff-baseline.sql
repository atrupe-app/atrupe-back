-- AlterTable
ALTER TABLE "delivery_info" ALTER COLUMN "deliveryDisplayMode" DROP NOT NULL;

-- RenameIndex
ALTER INDEX "fiscal_activation_attempts_invoicyConfigId_environment_docType_" RENAME TO "fiscal_activation_attempts_invoicyConfigId_environment_docT_key";

-- RenameIndex
ALTER INDEX "invoicy_environment_configs_invoicyConfigId_environment_docType" RENAME TO "invoicy_environment_configs_invoicyConfigId_environment_doc_key";

-- RenameIndex
ALTER INDEX "nfce_unique_emission" RENAME TO "nfces_companyId_numero_serie_ambiente_key";

