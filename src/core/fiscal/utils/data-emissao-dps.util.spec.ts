import { dataEmissaoDps } from './data-emissao-dps.util';

/**
 * A rejeição E0008 do Ambiente Nacional ("a data de emissão da DPS não pode
 * ser posterior à data do seu processamento") aparece quando o relógio de lá
 * está atrás do nosso. O recuo de um minuto é a orientação do provedor.
 */
describe('dataEmissaoDps', () => {
  it('recua um minuto', () => {
    const agora = new Date('2026-12-09T14:30:45.000Z');

    expect(dataEmissaoDps(agora).toISOString()).toBe(
      '2026-12-09T14:29:45.000Z',
    );
  });

  /**
   * Datar a nota no dia anterior desencontraria emissão e competência e
   * jogaria o documento para outro período — estrago maior do que a rejeição
   * que o recuo evita.
   */
  it('não atravessa a meia-noite: fica no começo do próprio dia', () => {
    // 00:00:30 no horário de Brasília (UTC-3).
    const agora = new Date('2026-12-09T03:00:30.000Z');

    expect(dataEmissaoDps(agora).toISOString()).toBe(
      '2026-12-09T03:00:00.000Z',
    );
  });

  it('um minuto cravado depois da meia-noite cai no começo do dia', () => {
    const agora = new Date('2026-12-09T03:01:00.000Z');

    expect(dataEmissaoDps(agora).toISOString()).toBe(
      '2026-12-09T03:00:00.000Z',
    );
  });

  /**
   * O dia é o civil brasileiro, não o do relógio do contêiner, que roda em
   * UTC: às 02:00 UTC ainda é o dia anterior aqui, e o recuo é normal.
   */
  it('usa o dia brasileiro, não o do relógio em UTC', () => {
    const agora = new Date('2026-12-09T02:00:30.000Z');

    expect(dataEmissaoDps(agora).toISOString()).toBe(
      '2026-12-09T01:59:30.000Z',
    );
  });
});
