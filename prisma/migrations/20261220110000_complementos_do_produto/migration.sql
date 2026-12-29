-- Complementos (20/12/2026): o que se acrescenta a um item depois de lançado
-- (acabamento, pedágio, hospedagem). O complemento tem o preço tabelado como
-- um produto e é oferecido pelos produtos que o cadastram.
ALTER TABLE "products" ADD COLUMN "isComplement" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "products" ADD COLUMN "complementFollowsItem" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "product_complements" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "complementId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_complements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "product_complements_productId_complementId_key" ON "product_complements"("productId", "complementId");
CREATE INDEX "product_complements_complementId_idx" ON "product_complements"("complementId");

ALTER TABLE "product_complements" ADD CONSTRAINT "product_complements_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "product_complements" ADD CONSTRAINT "product_complements_complementId_fkey" FOREIGN KEY ("complementId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
