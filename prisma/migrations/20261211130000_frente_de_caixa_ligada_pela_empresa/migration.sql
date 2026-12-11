-- A frente de caixa (PDV) vem desligada até a empresa ligar em
-- Configurações › Financeiro › Frente de caixa (Maicol, 11/12/2026).
ALTER TABLE "companies" ADD COLUMN "usesCashFront" BOOLEAN NOT NULL DEFAULT false;

-- Quem já usa continua com ela ligada: a empresa que já tem um caixa (ele
-- nasce na primeira abertura da tela) ou alguma venda enviada ao caixa
UPDATE "companies" SET "usesCashFront" = true
WHERE "id" IN (SELECT "companyId" FROM "cash_fronts")
   OR "id" IN (SELECT "companyId" FROM "pending_sales");
