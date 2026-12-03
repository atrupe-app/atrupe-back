import { generatePassword, parseArgs } from './create-system-admin';

describe('create-system-admin', () => {
  it('lê e-mail, nome e nível, com Equipe como padrão', () => {
    expect(
      parseArgs(['--email', 'Suporte@Atrupe.com.br', '--name', 'Suporte']),
    ).toEqual({
      email: 'suporte@atrupe.com.br',
      name: 'Suporte',
      role: 'STAFF',
      password: undefined,
      dryRun: false,
    });
  });

  it('aceita o Dono, a senha e o dry-run', () => {
    expect(
      parseArgs([
        '--email',
        'maicol@atrupe.com.br',
        '--name',
        'Maicol',
        '--role',
        'owner',
        '--password',
        's3nha',
        '--dry-run',
      ]),
    ).toMatchObject({ role: 'OWNER', password: 's3nha', dryRun: true });
  });

  it('recusa sem e-mail, sem nome ou com nível desconhecido', () => {
    expect(() => parseArgs(['--name', 'X'])).toThrow('--email');
    expect(() => parseArgs(['--email', 'a@b.c'])).toThrow('--name');
    expect(() =>
      parseArgs(['--email', 'a@b.c', '--name', 'X', '--role', 'CHEFE']),
    ).toThrow('--role');
  });

  it('gera senha de 16 caracteres', () => {
    const password = generatePassword();
    expect(password).toHaveLength(16);
    expect(password).not.toMatch(/[0OIl1]/);
  });
});
