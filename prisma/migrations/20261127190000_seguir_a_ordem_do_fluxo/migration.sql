-- Seguir a ordem do fluxo na produção (Maicol, 27/11/2026): a chave nasce
-- desligada, porque quem sobe do LITE não tinha dependência entre setores.
-- A empresa que já produz com tarefas continua como estava: ligada.
ALTER TABLE "companies" ADD COLUMN "followProductionFlow" BOOLEAN NOT NULL DEFAULT false;
UPDATE "companies" c SET "followProductionFlow" = true
WHERE EXISTS (
  SELECT 1 FROM "production_projects" p WHERE p."companyId" = c."id");
