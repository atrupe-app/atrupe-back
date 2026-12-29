-- A impressora digital da gráfica rápida no PRO (18/12/2026): no patrimônio,
-- qual configuração produtiva é o print colorido, qual é o preto e os papéis
-- que a máquina usa. Coluna nova e nula: nada do que existe muda.
ALTER TABLE "assets" ADD COLUMN "digitalPrint" JSONB;
