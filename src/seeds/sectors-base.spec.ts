import { BASE_SECTORS } from './sectors-base';

describe('os setores prontos: como cada um vende (31/12/2026)', () => {
  const names = (test: (s: (typeof BASE_SECTORS)[number]) => boolean) =>
    BASE_SECTORS.filter(test).map((sector) => sector.name);

  it('só vende hora de gente o setor de trabalho manual', () => {
    expect(
      names((s) => s.nature === 'PRODUCTIVE' && s.saleUnit === 'HOUR'),
    ).toEqual([
      'Confecção',
      'Criação',
      'Instalação',
      'Marcenaria',
      'Pintura',
      'Produção',
      'Serigrafia',
      'Serralheria',
    ]);
  });

  it('o setor de equipamento vende a produção dele', () => {
    const unitOf = (name: string) =>
      BASE_SECTORS.find((sector) => sector.name === name)?.saleUnit;
    expect(unitOf('Impressão')).toBe('M2');
    expect(unitOf('Gráfica Rápida')).toBe('UN');
    expect(unitOf('Locação de Painéis')).toBe('UN');
    expect(unitOf('Frota')).toBe('KM');
    expect(unitOf('CNC')).toBe('MACHINE_HOUR');
  });

  it('o administrativo não vende, e o Almoxarifado segue etapa da produção', () => {
    expect(names((s) => s.nature === 'ADMINISTRATIVE')).toEqual([
      'Administração',
      'Comercial',
      'Almoxarifado',
    ]);
    expect(
      BASE_SECTORS.find((s) => s.name === 'Almoxarifado')?.isProductionStage,
    ).toBe(true);
  });
});
