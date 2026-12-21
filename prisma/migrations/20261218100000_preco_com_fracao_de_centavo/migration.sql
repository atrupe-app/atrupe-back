-- O preço por unidade da variação e da faixa de quantidade passa a aceitar
-- fração de centavo (gráfica rápida, 18/12/2026): o cartão de visita custa
-- R$ 0,062 e o centavo inteiro distorcia a margem e o total. O valor continua
-- em centavos; o total do pedido é que se arredonda. Só alarga o tipo: nada
-- do que está gravado muda.
ALTER TABLE "product_variations" ALTER COLUMN "unitPrice" SET DATA TYPE DOUBLE PRECISION;
ALTER TABLE "product_price_tiers" ALTER COLUMN "unitPrice" SET DATA TYPE DOUBLE PRECISION;
