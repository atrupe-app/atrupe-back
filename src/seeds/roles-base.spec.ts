import { isKnownPermission } from '../core/auth/abac/permission-catalog';
import { BASE_ROLES } from './roles-base';

// O que é só do administrador (Maicol, 01/12/2026)
const ADMIN_ONLY = [
  'company_settings',
  'product_settings',
  'financial_settings',
  'sales_settings',
  'nota_fiscal',
  'invoice',
  'import_settings',
  'cost',
];

const roleOf = (name: string) =>
  BASE_ROLES.find((role) => role.name === name)!.permissions;

describe('cargos de fábrica', () => {
  it('só usam permissões do catálogo, sem repetir', () => {
    for (const role of BASE_ROLES) {
      expect(role.permissions.filter((p) => !isKnownPermission(p))).toEqual([]);
      expect(new Set(role.permissions).size).toBe(role.permissions.length);
    }
  });

  it('nenhum recebe configuração, custo ou precificação', () => {
    for (const role of BASE_ROLES) {
      const forbidden = role.permissions.filter((p) =>
        ADMIN_ONLY.includes(p.split(':')[0]),
      );
      expect(forbidden).toEqual([]);
    }
  });

  it('o vendedor vê só as vendas dele; o gerente comercial, as da equipe', () => {
    expect(roleOf('Vendedor')).not.toContain('sale:other_quotation:view');
    expect(roleOf('Vendedor')).not.toContain('dashboard:rankings:view');
    expect(roleOf('Gerente Comercial')).toContain('sale:other_quotation:view');
    expect(roleOf('Gerente Comercial')).toContain('dashboard:rankings:view');
  });

  it('o auxiliar financeiro trabalha as contas sem os totais da empresa', () => {
    const auxiliar = roleOf('Auxiliar Financeiro');
    expect(auxiliar).toContain('financial:payable:edit');
    expect(auxiliar).toContain('financial:receivable:edit');
    expect(auxiliar).not.toContain('dashboard:financial:view');
    expect(auxiliar).not.toContain('financial:flow:view');
    expect(auxiliar.filter((p) => p.startsWith('reports:'))).toEqual([]);
  });

  it('quem produz não vê valores', () => {
    for (const name of ['Impressor', 'Instalador', 'Gerente de Produção']) {
      expect(roleOf(name)).not.toContain('values:values:view');
    }
  });
});
