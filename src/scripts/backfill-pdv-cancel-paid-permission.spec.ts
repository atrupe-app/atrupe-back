import { grantCancelPaidPermission } from './backfill-pdv-cancel-paid-permission';

/**
 * "Cancelar venda paga" passa a ser recurso próprio (D3, 03/12/2026): quem
 * tinha o "Excluir" da frente de caixa ganha a permissão nova.
 */
describe('grantCancelPaidPermission', () => {
  it('quem exclui na frente de caixa ganha view+edit de pdv_cancel_paid', () => {
    const result = grantCancelPaidPermission([
      'financial:pdv:view',
      'financial:pdv:edit',
      'financial:pdv:delete',
    ]);
    expect(result).toEqual([
      'financial:pdv:view',
      'financial:pdv:edit',
      'financial:pdv:delete',
      'financial:pdv_cancel_paid:view',
      'financial:pdv_cancel_paid:edit',
    ]);
  });

  it('o curinga do recurso também concede', () => {
    expect(grantCancelPaidPermission(['financial:pdv:*'])).toEqual([
      'financial:pdv:*',
      'financial:pdv_cancel_paid:view',
      'financial:pdv_cancel_paid:edit',
    ]);
  });

  it('quem só opera o caixa não ganha, e o array volta igual', () => {
    const input = ['financial:pdv:view', 'financial:pdv:edit'];
    expect(grantCancelPaidPermission(input)).toBe(input);
  });

  it('é idempotente', () => {
    const once = grantCancelPaidPermission(['financial:pdv:delete']);
    expect(grantCancelPaidPermission(once)).toBe(once);
  });
});
