-- O processo de impressão passa a ser escolhido no tipo do patrimônio (Maicol, 24/12/2026)
ALTER TYPE "AssetRegisterType" ADD VALUE IF NOT EXISTS 'OFFSET_PRINTER';
