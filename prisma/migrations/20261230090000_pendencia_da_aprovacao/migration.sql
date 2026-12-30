-- A aprovação que ficou pela metade (Maicol, 29/12/2026): os passos de depois
-- da aprovação (etapas de produção, tarefas do gerenciador, conta do
-- terceirizado) que falharam ficam registrados no orçamento, com o motivo,
-- para o sistema tentar de novo sozinho e a ordem de serviço avisar. Nulo
-- quer dizer que nada ficou pendente.
ALTER TABLE "quotations" ADD COLUMN "approvalPending" JSONB;
