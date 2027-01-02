import { FEE_CATEGORY_MISSING, FEE_SUPPLIER_REQUIRED } from './card-fee';
import {
  allSettledNote,
  autoCompensatedNote,
  autoNotCoveredNote,
  autoProvisionedNote,
  autoSkippedMark,
  autoSkippedNote,
  counterCardNote,
} from './settlement-notes';

/**
 * As notas do cartão parcelado nas Observações do título (Maicol,
 * 01/01/2027): o que o sistema faz sozinho fica explicado no título.
 */
describe('Notas do cartão parcelado nas observações', () => {
  const base = {
    count: 4,
    method: 'Cartão de Crédito',
    account: 'Banco Sicredi',
    day: '01/01/2027',
  };

  it('todas baixadas na conta que provisiona e compensa sozinha: diz quando viram pagas e de onde vem a regra', () => {
    const note = allSettledNote({
      ...base,
      provisioned: true,
      autoCompensate: true,
    });
    expect(note).toBe(
      'Baixa de todas as parcelas: as 4 parcelas em aberto foram recebidas juntas em Cartão de Crédito, em 01/01/2027, e ficaram Provisionadas na conta Banco Sicredi. Cada parcela vira Paga sozinha na data do vencimento dela, e a taxa cadastrada na forma de pagamento sai como despesa. Quem faz isso é a opção "Compensar sozinho na data" da conta.',
    );
  });

  describe('parcelas com data de antes de a opção ser ligada', () => {
    const auto = {
      ...base,
      provisioned: true,
      autoCompensate: true,
      since: '10/01/2027',
    };

    it('uma só: a nota diz qual fica para o Compensar', () => {
      expect(allSettledNote({ ...auto, notCovered: [1] })).toBe(
        'Baixa de todas as parcelas: as 4 parcelas em aberto foram recebidas juntas em Cartão de Crédito, em 01/01/2027, e ficaram Provisionadas na conta Banco Sicredi. Cada parcela vira Paga sozinha na data do vencimento dela, e a taxa cadastrada na forma de pagamento sai como despesa. Quem faz isso é a opção "Compensar sozinho na data" da conta. A opção foi ligada em 10/01/2027 e vale dessa data em diante: a parcela 1, que é de antes, vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
      );
    });

    it('mais de uma: lista as parcelas', () => {
      expect(allSettledNote({ ...auto, notCovered: [1, 2] })).toContain(
        'as parcelas 1 e 2, que são de antes, viram Pagas quando forem compensadas, pelo botão Compensar ou pela conciliação.',
      );
      expect(allSettledNote({ ...auto, notCovered: [1, 2, 3] })).toContain(
        'as parcelas 1, 2 e 3, que são de antes, viram Pagas',
      );
    });

    it('todas: a nota não promete que viram pagas sozinhas', () => {
      const note = allSettledNote({ ...auto, notCovered: [1, 2, 3, 4] });
      expect(note).toBe(
        'Baixa de todas as parcelas: as 4 parcelas em aberto foram recebidas juntas em Cartão de Crédito, em 01/01/2027, e ficaram Provisionadas na conta Banco Sicredi. A opção "Compensar sozinho na data" da conta foi ligada em 10/01/2027 e vale dessa data em diante: estas parcelas são de antes, e cada uma vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
      );
      expect(note).not.toContain('sozinha');
    });

    it('nenhuma: a nota de sempre', () => {
      expect(allSettledNote({ ...auto, notCovered: [] })).toBe(
        allSettledNote({ ...base, provisioned: true, autoCompensate: true }),
      );
    });

    it('uma parcela baixada sozinha', () => {
      expect(
        autoNotCoveredNote({
          installmentNumber: 1,
          method: 'Cartão de Crédito',
          account: 'Banco Sicredi',
          since: '10/01/2027',
        }),
      ).toBe(
        'Parcela 1 provisionada em Cartão de Crédito, na conta Banco Sicredi. A opção "Compensar sozinho na data" da conta foi ligada em 10/01/2027 e vale dessa data em diante: esta parcela é de antes, e vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
      );
    });
  });

  it('todas baixadas na conta que só provisiona: diz que esperam o Compensar ou a conciliação', () => {
    const note = allSettledNote({
      ...base,
      provisioned: true,
      autoCompensate: false,
    });
    expect(note).toContain('ficaram Provisionadas na conta Banco Sicredi.');
    expect(note).toContain(
      'Cada parcela vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
    );
    expect(note).not.toContain('sozinha');
  });

  it('todas baixadas na conta que compensa na baixa: ficaram pagas, com a taxa lançada', () => {
    expect(
      allSettledNote({
        ...base,
        provisioned: false,
        autoCompensate: false,
        fee: 6000,
      }),
    ).toBe(
      'Baixa de todas as parcelas: as 4 parcelas em aberto foram recebidas juntas em Cartão de Crédito, em 01/01/2027, e ficaram Pagas. O valor entrou na conta Banco Sicredi nessa data. A taxa da operadora (R$\u00a060,00) saiu como despesa.',
    );
  });

  it('sem taxa, a nota não fala dela', () => {
    expect(
      allSettledNote({ ...base, provisioned: false, autoCompensate: false }),
    ).not.toContain('taxa');
  });

  it('uma parcela provisionada na conta que compensa sozinha', () => {
    expect(
      autoProvisionedNote({
        installmentNumber: 2,
        method: 'Cartão de Crédito',
        account: 'Banco Sicredi',
      }),
    ).toBe(
      'Parcela 2 provisionada em Cartão de Crédito, na conta Banco Sicredi. Ela vira Paga sozinha na data do vencimento, e a taxa cadastrada na forma de pagamento sai como despesa. Quem faz isso é a opção "Compensar sozinho na data" da conta.',
    );
  });

  it('a parcela que o sistema compensou: o dia, o valor, a conta e a taxa', () => {
    expect(
      autoCompensatedNote({
        installmentNumber: 2,
        day: '01/03/2027',
        amount: 25000,
        account: 'Banco Sicredi',
        fee: 1500,
      }),
    ).toBe(
      'Parcela 2 compensada sozinha em 01/03/2027: R$\u00a0250,00 na conta Banco Sicredi. A taxa da operadora (R$\u00a015,00) saiu como despesa.',
    );
    expect(
      autoCompensatedNote({
        installmentNumber: 2,
        day: '01/03/2027',
        amount: 25000,
        account: 'Banco Sicredi',
        fee: 0,
      }),
    ).toBe(
      'Parcela 2 compensada sozinha em 01/03/2027: R$\u00a0250,00 na conta Banco Sicredi.',
    );
  });

  it('a parcela que não deu para compensar: o motivo e o que fazer', () => {
    const semFornecedor = autoSkippedNote({
      installmentNumber: 3,
      method: 'Cartão de Crédito',
      reason: FEE_SUPPLIER_REQUIRED,
    });
    expect(semFornecedor.startsWith(autoSkippedMark(3))).toBe(true);
    expect(semFornecedor).toContain(
      'a forma de pagamento Cartão de Crédito tem taxa cadastrada, mas não tem o fornecedor que fica com a taxa (a operadora). Cadastre o fornecedor na forma de pagamento.',
    );
    expect(semFornecedor).toContain(
      'Ela continua Provisionada: o sistema tenta de novo no dia seguinte, ou compense pelo botão Compensar.',
    );

    expect(
      autoSkippedNote({
        installmentNumber: 3,
        method: 'Cartão de Crédito',
        reason: FEE_CATEGORY_MISSING,
      }),
    ).toContain(
      'o plano de contas não tem a categoria "Tarifa de Cartão de Crédito" (em Despesas Financeiras). Crie a categoria.',
    );

    expect(
      autoSkippedNote({
        installmentNumber: 3,
        method: 'Cartão de Crédito',
        reason: 'a parcela não tem valor recebido registrado',
      }),
    ).toContain(
      'Parcela 3 não foi compensada sozinha: a parcela não tem valor recebido registrado. Ela continua',
    );
  });

  // 02/01/2027: o cartão parcelado recebido no balcão
  describe('cartão parcelado no balcão', () => {
    const counter = {
      count: 4,
      amount: 100000,
      method: 'Cartão de Crédito',
      account: 'Banco Sicredi',
      day: '02/01/2027',
    };

    it('provisionadas: diz que o caixa recebeu cheio e como cada uma vira paga', () => {
      expect(
        counterCardNote({
          ...counter,
          provisioned: true,
          autoCompensate: false,
        }),
      ).toBe(
        'Cartão em 4 parcelas: R$\u00a01.000,00 recebidos em Cartão de Crédito, em 02/01/2027. O caixa recebeu o valor cheio, e as 4 parcelas, uma a cada vencimento, ficaram Provisionadas na conta Banco Sicredi. Cada parcela vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
      );
    });

    it('na conta que compensa sozinha: diz a data e de onde vem a regra', () => {
      expect(
        counterCardNote({
          ...counter,
          provisioned: true,
          autoCompensate: true,
        }),
      ).toBe(
        'Cartão em 4 parcelas: R$\u00a01.000,00 recebidos em Cartão de Crédito, em 02/01/2027. O caixa recebeu o valor cheio, e as 4 parcelas, uma a cada vencimento, ficaram Provisionadas na conta Banco Sicredi. Cada parcela vira Paga sozinha na data do vencimento dela, e a taxa cadastrada na forma de pagamento sai como despesa. Quem faz isso é a opção "Compensar sozinho na data" da conta.',
      );
    });

    it('na operadora: pagas, com o valor cheio no fechamento e a liquidação', () => {
      expect(
        counterCardNote({
          ...counter,
          account: 'Operadora Stone',
          provisioned: false,
          autoCompensate: false,
        }),
      ).toBe(
        'Cartão em 4 parcelas: R$\u00a01.000,00 recebidos em Cartão de Crédito, em 02/01/2027. O caixa recebeu o valor cheio, e as 4 parcelas, uma a cada vencimento, ficaram Pagas. O valor vai cheio para a conta Operadora Stone no fechamento do caixa e sai dela quando a operadora depositar (liquidação do cartão).',
      );
    });
  });
});
