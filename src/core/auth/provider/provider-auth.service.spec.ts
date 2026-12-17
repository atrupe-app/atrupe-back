import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

process.env.JWT_SECRET = 'segredo-de-teste';
process.env.JWT_REFRESH_SECRET = 'segredo-do-refresh-de-teste';

import { ProviderAuthService } from './provider-auth.service';

describe('ProviderAuthService', () => {
  const jwt = new JwtService({
    secret: 'segredo-de-teste',
    signOptions: { expiresIn: '4h' },
  });
  const prisma = {
    userIdentity: { findUnique: jest.fn(), upsert: jest.fn() },
    user: { findFirst: jest.fn() },
    customer: { findFirst: jest.fn() },
    ownershipTransfer: { findFirst: jest.fn() },
  };
  const tokens = { verify: jest.fn(), isEnabled: jest.fn() };
  const users = {
    findActiveById: jest.fn(),
    findByEmail: jest.fn(),
    createFromProvider: jest.fn(),
  };
  const auth = { login: jest.fn() };
  const access = { automationBlockOf: jest.fn() };
  const channel = { assertChannel: jest.fn() };
  const handoff = { withTicket: jest.fn() };
  const review = { checkLogin: jest.fn() };
  const protection = {
    assertEmailAllowed: jest.fn(),
    assertNotBlacklisted: jest.fn(),
  };
  let service: ProviderAuthService;

  const identity = {
    provider: 'GOOGLE' as const,
    subject: 'g-123',
    email: 'joao@grafica.com.br',
    name: 'João Silva',
  };
  const owner = (extra: Record<string, unknown> = {}) => ({
    id: 'u-1',
    email: 'joao@grafica.com.br',
    name: 'João',
    password: 'hash',
    userRole: [],
    employee: [
      {
        id: 'e-1',
        role: { isAdmin: true },
        company: { id: 'c-1', ownerUserId: 'u-1' },
      },
    ],
    ...extra,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    tokens.verify.mockResolvedValue(identity);
    access.automationBlockOf.mockResolvedValue(false);
    handoff.withTicket.mockImplementation((error) => error);
    auth.login.mockResolvedValue({ id: 'u-1', access_token: 't' });
    service = new ProviderAuthService(
      prisma as any,
      jwt,
      tokens as any,
      users as any,
      auth as any,
      access as any,
      channel as any,
      handoff as any,
      review as any,
      protection as any,
    );
  });

  const code = (error: any) => error?.getResponse?.()?.code;

  it('o titular com conta de senha entra pelo e-mail, e a identidade é guardada', async () => {
    users.findByEmail.mockResolvedValue(owner());
    const entry = await service.enter('GOOGLE', 'token', {});
    expect(entry).toMatchObject({ entered: true, login: { id: 'u-1' } });
    expect(users.findByEmail).toHaveBeenCalledWith('joao@grafica.com.br');
    expect(prisma.userIdentity.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ userId: 'u-1', subject: 'g-123' }),
      }),
    );
    expect(channel.assertChannel).toHaveBeenCalledWith('c-1');
    expect(review.checkLogin).toHaveBeenCalled();
  });

  it('reconhece primeiro pelo identificador, mesmo com outro e-mail no provedor', async () => {
    tokens.verify.mockResolvedValue({ ...identity, email: 'novo@gmail.com' });
    prisma.userIdentity.findUnique.mockResolvedValue({ userId: 'u-1' });
    users.findActiveById.mockResolvedValue(owner());
    const entry = await service.enter('GOOGLE', 'token', {});
    expect(entry.entered).toBe(true);
    expect(users.findByEmail).not.toHaveBeenCalled();
  });

  it('o comprovante recusado não chega a procurar usuário', async () => {
    tokens.verify.mockRejectedValue(new UnauthorizedException());
    await expect(service.enter('GOOGLE', 'x', {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(users.findByEmail).not.toHaveBeenCalled();
  });

  it('o colaborador não entra, nem com cargo de administrador', async () => {
    users.findByEmail.mockResolvedValue(
      owner({
        id: 'u-2',
        employee: [
          {
            id: 'e-2',
            role: { isAdmin: true },
            company: { id: 'c-1', ownerUserId: 'u-1' },
          },
        ],
      }),
    );
    const error = await service.enter('GOOGLE', 't', {}).catch((e) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(code(error)).toBe('PROVIDER_ONLY_OWNER');
    expect(auth.login).not.toHaveBeenCalled();
    expect(prisma.userIdentity.upsert).not.toHaveBeenCalled();
  });

  it('na empresa sem titular gravado, entra o cargo de administrador', async () => {
    const legacy = (isAdmin: boolean) =>
      owner({
        employee: [
          {
            id: 'e-1',
            role: { isAdmin },
            company: { id: 'c-1', ownerUserId: null },
          },
        ],
      });
    users.findByEmail.mockResolvedValue(legacy(true));
    await expect(service.enter('GOOGLE', 't', {})).resolves.toMatchObject({
      entered: true,
    });
    users.findByEmail.mockResolvedValue(legacy(false));
    await expect(service.enter('GOOGLE', 't', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('o Super Admin recebe a recusa de dados inválidos', async () => {
    users.findByEmail.mockResolvedValue(
      owner({ userRole: [{ isSystemAdmin: true }], employee: [] }),
    );
    const error = await service.enter('GOOGLE', 't', {}).catch((e) => e);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(code(error)).toBeUndefined();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('as travas do login valem: bloqueio, endereço do beta e conta em análise', async () => {
    users.findByEmail.mockResolvedValue(owner());

    access.automationBlockOf.mockResolvedValueOnce(true);
    const blocked = await service.enter('GOOGLE', 't', {}).catch((e) => e);
    expect(blocked.getStatus()).toBe(423);

    const wrong = new ConflictException({ code: 'WRONG_CHANNEL_BETA' });
    channel.assertChannel.mockRejectedValueOnce(wrong);
    await expect(service.enter('GOOGLE', 't', {})).rejects.toBe(wrong);
    expect(handoff.withTicket).toHaveBeenCalledWith(wrong, 'u-1', false);

    const review403 = new ForbiddenException({ code: 'ACCOUNT_UNDER_REVIEW' });
    review.checkLogin.mockRejectedValueOnce(review403);
    await expect(service.enter('GOOGLE', 't', {})).rejects.toBe(review403);

    expect(auth.login).not.toHaveBeenCalled();
    expect(prisma.userIdentity.upsert).not.toHaveBeenCalled();
  });

  it('quem transferiu o ambiente é informado do motivo', async () => {
    users.findByEmail.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue({ id: 'u-9' });
    prisma.ownershipTransfer.findFirst.mockResolvedValue({
      companyName: 'Gráfica X',
      acceptedAt: new Date('2026-12-01T12:00:00Z'),
    });
    const error = await service.enter('GOOGLE', 't', {}).catch((e) => e);
    expect(code(error)).toBe('ACCESS_TRANSFERRED');
  });

  it('o usuário inativo não entra e não abre outro cadastro', async () => {
    users.findByEmail.mockResolvedValue(null);
    prisma.user.findFirst.mockResolvedValue({ id: 'u-9' });
    prisma.ownershipTransfer.findFirst.mockResolvedValue(null);
    const error = await service.enter('GOOGLE', 't', {}).catch((e) => e);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(code(error)).toBeUndefined();
  });

  describe('sem conta', () => {
    beforeEach(() => {
      users.findByEmail.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.customer.findFirst.mockResolvedValue(null);
    });

    it('devolve o vale, sem criar nada, depois das regras do e-mail do teste', async () => {
      const entry = await service.enter('GOOGLE', 't', {});
      expect(entry).toMatchObject({
        entered: false,
        name: 'João Silva',
        email: 'joao@grafica.com.br',
      });
      expect(protection.assertEmailAllowed).toHaveBeenCalledWith(
        'joao@grafica.com.br',
      );
      expect(protection.assertNotBlacklisted).toHaveBeenCalled();
      expect(users.createFromProvider).not.toHaveBeenCalled();
    });

    it('o cadastro usa o e-mail do vale, e não um que venha na chamada', async () => {
      const entry: any = await service.enter('GOOGLE', 't', {});
      users.createFromProvider.mockResolvedValue({ eventId: 'ev' });
      await service.signup(
        {
          voucher: entry.signup,
          name: ' João da Gráfica ',
          company: 'Gráfica X',
          mobile: '(47) 99999-0000',
          termsAccepted: true,
          termsVersion: 3,
          email: 'vitima@empresa.com.br',
        } as any,
        {},
      );
      const [data, linked] = users.createFromProvider.mock.calls[0];
      expect(data).toMatchObject({
        email: 'joao@grafica.com.br',
        name: 'João da Gráfica',
        company: 'Gráfica X',
        termsAccepted: true,
        termsVersion: 3,
      });
      expect(linked).toEqual({
        provider: 'GOOGLE',
        subject: 'g-123',
        email: 'joao@grafica.com.br',
      });
    });

    it('recusa o vale vencido, o adulterado e o token da sessão', async () => {
      const refused = async (voucher: unknown) => {
        const error = await service
          .signup({ voucher, company: 'X', mobile: '1' } as any, {})
          .catch((e) => e);
        expect(code(error)).toBe('PROVIDER_SIGNUP_EXPIRED');
      };
      const entry: any = await service.enter('GOOGLE', 't', {});
      await refused(entry.signup.slice(0, -3) + 'abc');
      await refused(
        jwt.sign({ sub: 'g-123', email: 'a@b.c', provider: 'GOOGLE' }),
      );
      await refused(undefined);
      jest.useFakeTimers().setSystemTime(Date.now() + 31 * 60 * 1000);
      await refused(entry.signup);
      jest.useRealTimers();
      expect(users.createFromProvider).not.toHaveBeenCalled();
    });

    it('o e-mail que já é de um cliente não abre outro cadastro', async () => {
      prisma.customer.findFirst.mockResolvedValue({ id: 'cust' });
      await expect(service.enter('GOOGLE', 't', {})).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });
});
