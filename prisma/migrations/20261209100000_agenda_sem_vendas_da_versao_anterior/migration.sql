-- A Agenda de entrega da versão nova começa limpa (Maicol, 09/12/2026): as
-- vendas feitas na versão anterior não entram nela. Daqui em diante o código
-- faz isso na passagem para o beta; esta migração faz o mesmo, uma vez, para
-- as empresas que já estão no beta, pela data em que cada uma entrou (a lista
-- "beta" em system_settings).
--
-- Nada é apagado: a agenda sai da lista (isActive = false, o mesmo do
-- "excluir" da agenda). A venda, a O.S. e o financeiro ficam como estão.
-- Rodar de novo não muda nada.
UPDATE "delivery_schedules" AS ds
SET "isActive" = false
FROM (
  SELECT entry.key AS company_id,
         (entry.value ->> 'since')::timestamptz AS since
  FROM "system_settings" AS s,
       jsonb_each(s."value" -> 'companies') AS entry
  WHERE s."key" = 'beta'
    AND COALESCE(entry.value ->> 'since', '') <> ''
) AS b
WHERE ds."isActive" = true
  AND ds."createdAt" < b.since
  AND (
    ds."companyId" = b.company_id
    OR EXISTS (
      SELECT 1 FROM "quotations" AS q
      WHERE q."id" = ds."quotationId" AND q."companyId" = b.company_id
    )
    OR EXISTS (
      SELECT 1 FROM "orders" AS o
      JOIN "quotations" AS q ON q."id" = o."quotationId"
      WHERE o."id" = ds."orderId" AND q."companyId" = b.company_id
    )
  );
