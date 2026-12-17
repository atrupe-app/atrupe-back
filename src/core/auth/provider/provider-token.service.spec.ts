import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';
import { generateKeyPairSync } from 'crypto';

import { ProviderTokenService } from './provider-token.service';

jest.mock('axios');

const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad';
const WORK = '11111111-2222-3333-4444-555555555555';

describe('ProviderTokenService', () => {
  const session = new JwtService({ secret: 'segredo-da-sessao' });
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1' };
  const privatePem = (key: typeof pair.privateKey) =>
    key.export({ type: 'pkcs8', format: 'pem' }).toString();

  const sign = (
    claims: Record<string, unknown>,
    options: { key?: typeof pair.privateKey; kid?: string } = {},
  ) =>
    session.sign(claims, {
      privateKey: privatePem(options.key ?? pair.privateKey),
      secret: privatePem(options.key ?? pair.privateKey),
      algorithm: 'RS256',
      keyid: options.kid ?? 'k1',
    });

  const google = (extra: Record<string, unknown> = {}) => ({
    iss: 'https://accounts.google.com',
    aud: 'google-do-atrupe',
    sub: 'g-123',
    email: 'Joao@Grafica.com.br',
    email_verified: true,
    name: 'João Silva',
    ...extra,
  });

  const microsoft = (tid: string, extra: Record<string, unknown> = {}) => ({
    iss: `https://login.microsoftonline.com/${tid}/v2.0`,
    aud: 'microsoft-do-atrupe',
    tid,
    sub: 'm-456',
    email: 'joao@outlook.com',
    name: 'João Silva',
    ...extra,
  });

  let service: ProviderTokenService;

  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'google-do-atrupe';
    process.env.MICROSOFT_CLIENT_ID = 'microsoft-do-atrupe';
    (axios.get as jest.Mock).mockReset();
    (axios.get as jest.Mock).mockResolvedValue({ data: { keys: [jwk] } });
    service = new ProviderTokenService(session);
  });

  const refused = (promise: Promise<unknown>, code?: string) =>
    promise.then(
      () => {
        throw new Error('deveria recusar');
      },
      (error) => {
        expect(error).toBeInstanceOf(UnauthorizedException);
        expect((error.getResponse() as any).code).toBe(code);
      },
    );

  it('aceita o comprovante do Google e normaliza o e-mail', async () => {
    await expect(service.verify('GOOGLE', sign(google()))).resolves.toEqual({
      provider: 'GOOGLE',
      subject: 'g-123',
      email: 'joao@grafica.com.br',
      name: 'João Silva',
    });
  });

  it('recusa o comprovante emitido para outro site', () =>
    refused(service.verify('GOOGLE', sign(google({ aud: 'outro-site' })))));

  it('recusa o comprovante assinado com outra chave', () =>
    refused(
      service.verify('GOOGLE', sign(google(), { key: other.privateKey })),
    ));

  it('recusa o comprovante assinado com a chave pública como segredo (HS256)', () => {
    const publicPem = pair.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const forged = session.sign(google(), {
      secret: publicPem,
      algorithm: 'HS256',
      keyid: 'k1',
    });
    return refused(service.verify('GOOGLE', forged));
  });

  it('recusa o comprovante de outro emissor', () =>
    refused(
      service.verify('GOOGLE', sign(google({ iss: 'https://evil.example' }))),
    ));

  it('recusa o comprovante vencido e o antigo', async () => {
    const now = Math.floor(Date.now() / 1000);
    await refused(
      service.verify(
        'GOOGLE',
        sign(google({ iat: now - 7200, exp: now - 3600 })),
      ),
    );
    await refused(
      service.verify(
        'GOOGLE',
        sign(google({ iat: now - 1800, exp: now + 1800 })),
      ),
    );
  });

  it('recusa o e-mail que o Google não verificou', () =>
    refused(
      service.verify('GOOGLE', sign(google({ email_verified: false }))),
      'PROVIDER_EMAIL_NOT_VERIFIED',
    ));

  it('recusa sem o provedor configurado', () => {
    delete process.env.GOOGLE_CLIENT_ID;
    expect(service.isEnabled('GOOGLE')).toBe(false);
    return refused(service.verify('GOOGLE', sign(google())));
  });

  it('aceita a conta pessoal da Microsoft', async () => {
    await expect(
      service.verify('MICROSOFT', sign(microsoft(PERSONAL))),
    ).resolves.toEqual({
      provider: 'MICROSOFT',
      subject: `${PERSONAL}:m-456`,
      email: 'joao@outlook.com',
      name: 'João Silva',
    });
  });

  it('recusa o e-mail da conta de empresa sem a garantia da Microsoft', () =>
    refused(
      service.verify(
        'MICROSOFT',
        sign(microsoft(WORK, { email: 'dono@vitima.com.br' })),
      ),
      'PROVIDER_EMAIL_NOT_VERIFIED',
    ));

  it('aceita a conta de empresa com o domínio verificado (xms_edov)', async () => {
    const identity = await service.verify(
      'MICROSOFT',
      sign(microsoft(WORK, { email: 'ana@grafica.com.br', xms_edov: true })),
    );
    expect(identity.email).toBe('ana@grafica.com.br');
    expect(identity.subject).toBe(`${WORK}:m-456`);
  });

  it('recusa o emissor que não é o do diretório da pessoa', () =>
    refused(
      service.verify(
        'MICROSOFT',
        sign(
          microsoft(PERSONAL, {
            iss: `https://login.microsoftonline.com/${WORK}/v2.0`,
          }),
        ),
      ),
    ));

  it('não busca as chaves a cada comprovante com chave desconhecida', async () => {
    await refused(service.verify('GOOGLE', sign(google(), { kid: 'x1' })));
    await refused(service.verify('GOOGLE', sign(google(), { kid: 'x2' })));
    expect(axios.get).toHaveBeenCalledTimes(1);
  });
});
