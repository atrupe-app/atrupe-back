-- "Compensar sozinho na data" (01/01/2027): a opção da regra da conta que
-- provisiona o recebimento. Ligada, a parcela provisionada vira paga sozinha
-- na data dela. Nasce desligada em todas as regras que já existem: nada muda
-- para quem não ligar. A segunda coluna guarda quando a opção foi ligada: só
-- compensa sozinha a parcela cuja data é desse dia em diante.
ALTER TABLE "bank_account_cash_controls" ADD COLUMN "autoCompensate" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "bank_account_cash_controls" ADD COLUMN "autoCompensateSince" TIMESTAMP(3);
