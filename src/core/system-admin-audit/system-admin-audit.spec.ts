import {
  companyOf,
  sanitize,
  shouldRecord,
} from './system-admin-audit.service';

/**
 * O registro do Super Admin (§B, 03/12/2026): só escrita, só Super Admin,
 * sem senhas nem chaves, e com a conta quando a rota diz.
 */
describe('registro do Super Admin', () => {
  it('registra só o que muda algo, e só de um Super Admin', () => {
    expect(shouldRecord({ isSystemAdmin: true }, 'POST')).toBe(true);
    expect(shouldRecord({ isSystemAdmin: true }, 'DELETE')).toBe(true);
    expect(shouldRecord({ isSystemAdmin: true }, 'GET')).toBe(false);
    expect(shouldRecord({ isSystemAdmin: false }, 'POST')).toBe(false);
    expect(shouldRecord(undefined, 'POST')).toBe(false);
  });

  it('esconde senhas, chaves e tokens, em qualquer nível', () => {
    expect(
      sanitize({
        name: 'Conta',
        password: '123',
        adminPassword: 'x',
        asaas: { apiKey: 'k', url: 'u' },
        certificado: 'base64',
      }),
    ).toEqual({
      name: 'Conta',
      password: '[oculto]',
      adminPassword: '[oculto]',
      asaas: { apiKey: '[oculto]', url: 'u' },
      certificado: '[oculto]',
    });
  });

  it('corta textos e listas longas, e para na profundidade 4', () => {
    const out = sanitize({
      text: 'a'.repeat(600),
      items: Array.from({ length: 60 }, (_, i) => i),
      a: { b: { c: { d: { e: 1 } } } },
    }) as Record<string, unknown>;
    expect((out.text as string).length).toBe(501);
    expect((out.items as unknown[]).length).toBe(51);
    expect(out.a).toEqual({ b: { c: { d: '[…]' } } });
  });

  it('acha a conta na rota, no corpo, na query ou na sessão', () => {
    expect(companyOf({ params: { companyId: 'c1' } })).toBe('c1');
    expect(companyOf({ body: { companyId: 'c2' } })).toBe('c2');
    expect(companyOf({ query: { companyId: 'c3' } })).toBe('c3');
    expect(companyOf({ user: { companyId: 'c4' } })).toBe('c4');
    expect(companyOf({ params: { id: 'x' } })).toBeNull();
  });
});
