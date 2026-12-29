-- O custo do material e da combinação (marca × cor) passa a aceitar fração
-- de centavo (18/12/2026): a folha de sulfite custa R$ 0,045 e o centavo
-- inteiro errava 10% ou mais. Continua em centavos. Só alarga o tipo: nada
-- do que está gravado muda.
ALTER TABLE "materials" ALTER COLUMN "cost" SET DATA TYPE DOUBLE PRECISION;
ALTER TABLE "material_variations" ALTER COLUMN "cost" SET DATA TYPE DOUBLE PRECISION;
