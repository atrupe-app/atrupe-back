-- O preço do produto que acompanha a composição (DC-14; Maicol, 29/12/2026).
-- Falso em todos: o preço tabelado de hoje não muda até a pessoa usar o
-- preço sugerido
ALTER TABLE "products" ADD COLUMN "priceFromComposition" BOOLEAN NOT NULL DEFAULT false;
