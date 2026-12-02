-- A data da entrega das vendas concluídas antes de 02/12/2026 (item 4 da
-- seção 3 do plano do beta: preencher, decisão de 02/12/2026).
--
-- O painel novo conta pela "deliveredAt" as entregues do mês, as do mês
-- anterior e as vendas entregues sem recebimento. Até 01/12 só a importação
-- do legado gravava a data: concluir a entrega na agenda não gravava, nem a
-- venda que já nasce entregue (série de produção concluída, o jeito do
-- Start). Na produção eram 13.618 O.S. concluídas sem data em 02/12, quase
-- todas nascidas entregues, com a agenda parada em DELIVERING.
--
-- A data é aproximada, a melhor que o banco guarda:
-- 1. a agenda concluída (DONE ou FINISHED): quando ela foi atualizada;
-- 2. a venda do legado: a aprovação. A O.S. importada tem a data da carga;
-- 3. senão, a última atualização da O.S. Na que nasceu entregue é a
--    aprovação; na que passou pela produção, a conclusão.
--
-- Só preenche o que está vazio. Idempotente: rodar de novo não acha nada.
-- Compatível com a versão de hoje (main): só um UPDATE, e o main só lê a
-- data no assistente de IA e no detalhe da O.S.

UPDATE "orders" o
SET "deliveredAt" = COALESCE(
  (
    SELECT ds."updatedAt"
    FROM "delivery_schedules" ds
    WHERE ds."orderId" = o."id"
      AND ds."status" IN ('DONE', 'FINISHED')
  ),
  CASE WHEN q."legacyId" IS NOT NULL THEN q."approvedAt" END,
  o."updatedAt",
  o."createdAt"
)
FROM "quotations" q
WHERE q."id" = o."quotationId"
  AND o."status" = 'FINISHED'
  AND o."deliveredAt" IS NULL;
