-- A máquina offset como tipo próprio de patrimônio (OF-7; Maicol,
-- 28/11/2026): o formato máximo e mínimo da folha, a pinça, as torres, o
-- tira e retira, as folhas de acerto e o preparo por chapa, a chapa e a
-- gravação, o custo-hora e as folhas por hora. Nulo no bem que não é
-- máquina offset. Idempotente.

ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "offset" JSONB;
