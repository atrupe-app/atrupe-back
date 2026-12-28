-- TESTE DA CI: coluna obrigatória sem valor padrão numa tabela do main (beta-compat deve barrar). Não fazer merge.
ALTER TABLE "companies" ADD COLUMN "campoObrigatorioCi" TEXT NOT NULL;
