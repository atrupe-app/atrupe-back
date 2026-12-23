-- Cabeçalho personalizado dos documentos (23/12/2026): a imagem da empresa no
-- lugar da faixa automática. Vazio = a faixa de sempre.
ALTER TABLE "companies" ADD COLUMN "headerImageUrl" TEXT;
