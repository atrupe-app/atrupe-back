-- Quem cancelou ou descartou a venda da frente de caixa (FC-13, D3,
-- 03/12/2026): o cancelamento e o descarte gravam quem e quando, além da
-- justificativa. Só acrescenta; o que já foi cancelado fica sem autor.
ALTER TABLE "pending_sales" ADD COLUMN "cancelledById" TEXT;
ALTER TABLE "pending_sales" ADD COLUMN "cancelledByName" TEXT;
