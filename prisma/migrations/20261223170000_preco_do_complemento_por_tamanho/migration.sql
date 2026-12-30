-- Preço do complemento por tamanho da folha (23/12/2026)
CREATE TABLE "product_format_prices" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_format_prices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "product_format_prices_productId_format_key" ON "product_format_prices"("productId", "format");

ALTER TABLE "product_format_prices" ADD CONSTRAINT "product_format_prices_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
