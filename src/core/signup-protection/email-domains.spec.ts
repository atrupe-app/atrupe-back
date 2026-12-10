import { classifyEmail, domainIn, emailDomain } from './email-domains';
import { looksAutomated, normalizeScreenPath, phoneDigits } from './automation';
import { normalizeSettings } from './signup-protection.settings';

describe('e-mail do cadastro', () => {
  it('reconhece o e-mail da empresa', () => {
    expect(classifyEmail('joao@graficabonita.com.br')).toBe('CORPORATE');
    expect(classifyEmail('Joao@Empresa.COM')).toBe('CORPORATE');
  });

  it('reconhece os provedores pessoais, inclusive subdomínios', () => {
    expect(classifyEmail('joao@gmail.com')).toBe('FREE');
    expect(classifyEmail('joao@hotmail.com.br')).toBe('FREE');
    expect(classifyEmail('joao@outlook.com')).toBe('FREE');
    expect(classifyEmail('joao@bol.com.br')).toBe('FREE');
    expect(classifyEmail('joao@mail.yahoo.com.br')).toBe('FREE');
  });

  it('reconhece as caixas temporárias', () => {
    expect(classifyEmail('x@mailinator.com')).toBe('DISPOSABLE');
    expect(classifyEmail('x@yopmail.com')).toBe('DISPOSABLE');
  });

  it('recusa o endereço sem domínio', () => {
    expect(classifyEmail('joao')).toBe('INVALID');
    expect(classifyEmail('joao@localhost')).toBe('INVALID');
    expect(emailDomain(null)).toBe('');
  });

  it('confere domínio e subdomínio numa lista', () => {
    expect(domainIn('concorrente.com.br', ['concorrente.com.br'])).toBe(true);
    expect(domainIn('vendas.concorrente.com.br', ['concorrente.com.br'])).toBe(
      true,
    );
    expect(domainIn('naoconcorrente.com.br', ['concorrente.com.br'])).toBe(
      false,
    );
  });
});

describe('sinais de navegador automatizado', () => {
  it('o navegador que se declara automatizado', () => {
    expect(looksAutomated('Mozilla/5.0 Chrome/120', true)).toBe(true);
  });

  it('os user agents de robô e navegador sem tela', () => {
    expect(
      looksAutomated('Mozilla/5.0 HeadlessChrome/120.0.0.0 Safari/537.36'),
    ).toBe(true);
    expect(looksAutomated('python-requests/2.31')).toBe(true);
    expect(looksAutomated('curl/8.4.0')).toBe(true);
  });

  it('um navegador comum não é robô', () => {
    expect(
      looksAutomated(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      ),
    ).toBe(false);
    expect(looksAutomated(null)).toBe(false);
  });
});

describe('celular e tela', () => {
  it('compara o celular só pelos dígitos, sem o 55', () => {
    expect(phoneDigits('(11) 98765-4321')).toBe('11987654321');
    expect(phoneDigits('+55 11 98765-4321')).toBe('11987654321');
    expect(phoneDigits('1234')).toBeNull();
  });

  it('a mesma tela com outro registro conta uma vez', () => {
    expect(normalizeScreenPath('/orcamentos/123/editar')).toBe(
      '/orcamentos/:id/editar',
    );
    expect(
      normalizeScreenPath(
        '/clientes/3f2504e0-4f89-11d3-9a0c-0305e82c3301?aba=dados',
      ),
    ).toBe('/clientes/:id');
    expect(
      normalizeScreenPath('/configuracoes/empresa-e-sistema/assinatura'),
    ).toBe('/configuracoes/empresa-e-sistema/assinatura');
  });
});

describe('regras gravadas', () => {
  it('completa o que falta com os padrões', () => {
    const settings = normalizeSettings({ corporateEmailRequired: false });
    expect(settings.corporateEmailRequired).toBe(false);
    expect(settings.blockOnSuspicion).toBe(true);
    expect(settings.rules.tour).toBe(true);
    expect(settings.exemptEmailDomains).toContain('teste.atrupe.com.br');
  });

  it('limpa as listas e limita os números', () => {
    const settings = normalizeSettings({
      blockedEmailDomains: [' @Concorrente.com.br ', 'concorrente.com.br', 7],
      tour: { windowMinutes: 1, minScreens: 'x', maxWrites: 3 },
    });
    expect(settings.blockedEmailDomains).toEqual(['concorrente.com.br']);
    expect(settings.tour).toEqual({
      windowMinutes: 10,
      minScreens: 25,
      maxWrites: 3,
    });
  });
});
