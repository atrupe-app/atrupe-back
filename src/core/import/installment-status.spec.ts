import {
  normalizeInstallmentStatus,
  resolveInstallmentStatus,
} from './installment-status';

describe('normalizeInstallmentStatus', () => {
  it('aceita os nomes do enum', () => {
    expect(normalizeInstallmentStatus('PENDING')).toBe('PENDING');
    expect(normalizeInstallmentStatus('PAID')).toBe('PAID');
    expect(normalizeInstallmentStatus('OVERDUE')).toBe('OVERDUE');
    expect(normalizeInstallmentStatus('CANCELED')).toBe('CANCELED');
  });

  it('aceita o nome em português, que era o que o extrator do legado emitia', () => {
    expect(normalizeInstallmentStatus('PAGO')).toBe('PAID');
    expect(normalizeInstallmentStatus('PENDENTE')).toBe('PENDING');
    expect(normalizeInstallmentStatus('VENCIDO')).toBe('OVERDUE');
    expect(normalizeInstallmentStatus('CANCELADO')).toBe('CANCELED');
  });

  it('não se perde com caixa, acento e espaço de planilha', () => {
    expect(normalizeInstallmentStatus(' pago ')).toBe('PAID');
    expect(normalizeInstallmentStatus('Em  Aberto')).toBe('PENDING');
    expect(normalizeInstallmentStatus('CANCELADA')).toBe('CANCELED');
    expect(normalizeInstallmentStatus('baixado')).toBe('PAID');
  });

  it('devolve nulo no vazio e no desconhecido, para a validação reprovar', () => {
    expect(normalizeInstallmentStatus('')).toBeNull();
    expect(normalizeInstallmentStatus('   ')).toBeNull();
    expect(normalizeInstallmentStatus(null)).toBeNull();
    expect(normalizeInstallmentStatus(undefined)).toBeNull();
    expect(normalizeInstallmentStatus('QUASE PAGO')).toBeNull();
  });
});

describe('resolveInstallmentStatus', () => {
  it('a situação informada manda', () => {
    expect(resolveInstallmentStatus({ Status: 'PAGO' })).toBe('PAID');
    expect(
      resolveInstallmentStatus({ Status: 'CANCELADO', DataPagamento: '' }),
    ).toBe('CANCELED');
  });

  it('sem situação, a data de pagamento diz que foi baixada', () => {
    expect(resolveInstallmentStatus({ DataPagamento: '2024-12-02' })).toBe(
      'PAID',
    );
    expect(resolveInstallmentStatus({})).toBe('PENDING');
    expect(resolveInstallmentStatus({ Status: '', DataPagamento: '' })).toBe(
      'PENDING',
    );
  });

  it('situação desconhecida não apaga o pagamento informado', () => {
    expect(
      resolveInstallmentStatus({
        Status: 'SITUACAO QUE NAO EXISTE',
        DataPagamento: '2024-12-02',
      }),
    ).toBe('PAID');
  });
});
