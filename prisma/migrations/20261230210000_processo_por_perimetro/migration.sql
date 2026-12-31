-- O processo vendido por metro linear pode contar o perímetro do item (o
-- contorno, os quatro lados) em vez da largura (30/12/2026). Quem já existe
-- continua pela largura.
CREATE TYPE "ComplementLengthBy" AS ENUM ('WIDTH', 'PERIMETER');

ALTER TABLE "products" ADD COLUMN "complementLengthBy" "ComplementLengthBy" NOT NULL DEFAULT 'WIDTH';
