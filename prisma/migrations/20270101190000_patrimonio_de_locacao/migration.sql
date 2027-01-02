-- O painel ou equipamento de locação (Maicol, 01/01/2027): mais um tipo de
-- patrimônio, medido em dias, que entra na composição como qualquer máquina.
ALTER TYPE "AssetRegisterType" ADD VALUE IF NOT EXISTS 'RENTAL';
ALTER TYPE "AssetUnit" ADD VALUE IF NOT EXISTS 'DAY';
