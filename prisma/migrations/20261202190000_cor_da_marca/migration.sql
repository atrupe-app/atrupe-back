-- A cor da marca da empresa (Configuração da empresa › Personalização).
-- Até aqui o front guardava a cor só num cookie do navegador, porque a API
-- recusava o campo. Guarda só as entradas do motor de tons do front:
-- { "engine": 1, "brand": "#1D3F9E", "accent": null, "background": "marca" }.
-- Opcional: sem ela, vale o laranja da Atrupe. Só acrescenta, e a versão de
-- hoje (main) não lê a coluna.
ALTER TABLE "companies" ADD COLUMN "theme" JSONB;
