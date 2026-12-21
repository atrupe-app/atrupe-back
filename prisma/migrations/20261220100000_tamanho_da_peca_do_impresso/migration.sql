-- Gráfica rápida (20/12/2026): o produto diz se a peça é a folha inteira (ou
-- tem tamanho fixo) ou se o tamanho muda a cada pedido. Só neste último o
-- orçamento pede largura e altura.
ALTER TABLE "products" ADD COLUMN "freePieceSize" BOOLEAN NOT NULL DEFAULT false;

-- Quem já vende impresso continua como está: o produto do tipo Gráfica sem
-- tamanho gravado seguia pedindo a medida no orçamento, e segue pedindo.
UPDATE "products" p
SET "freePieceSize" = true
WHERE p."structure" = 'SHEET'
  AND NOT EXISTS (
    SELECT 1 FROM "product_items" i
    WHERE i."productId" = p."id" AND i."width" > 0 AND i."height" > 0
  );
