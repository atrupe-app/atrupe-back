-- O limite de crédito vem desligado na empresa nova até ela ligar em
-- Configurações › Financeiro › Limite de crédito (Maicol, 22/12/2026).
ALTER TABLE "companies" ADD COLUMN "usesCreditLimit" BOOLEAN NOT NULL DEFAULT false;

-- As empresas que já existem continuam como estavam: ligado
UPDATE "companies" SET "usesCreditLimit" = true;
