-- O processo que representa um complemento no PRO (Maicol, 23/12/2026)
ALTER TABLE "processes" ADD COLUMN "complementProductId" TEXT;
ALTER TABLE "processes" ADD COLUMN "complementApprovedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "processes_complementProductId_key" ON "processes"("complementProductId");

ALTER TABLE "processes" ADD CONSTRAINT "processes_complementProductId_fkey" FOREIGN KEY ("complementProductId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
