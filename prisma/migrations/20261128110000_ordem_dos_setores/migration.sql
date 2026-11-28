-- A ordem dos setores, arrumada pela empresa na tela de Setores (Maicol,
-- 28/11/2026). Zero = ainda não arrumado: continua valendo a ordem do nome.
ALTER TABLE "sectors" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;
