-- A CNC vende a hora do equipamento, e não a das pessoas (31/12/2026)
ALTER TYPE "SectorSaleUnit" ADD VALUE 'MACHINE_HOUR' AFTER 'HOUR';
