-- As faixas de espaço dos arquivos de produção saem do catálogo (Maicol,
-- 11/12/2026): não aparecem em Planos nem nos complementos comuns. São
-- oferecidas só quando o espaço passa de 80% (a cota grátis ou a faixa
-- contratada), pelo "Mais espaço". Quem já tem uma faixa continua com ela.
UPDATE "features"
SET "listed" = false, "updatedAt" = NOW()
WHERE "key" IN ('production_storage_50gb', 'production_storage_200gb');
