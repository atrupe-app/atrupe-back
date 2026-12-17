import { ConflictException, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { UserOnboardingService } from './user-onboarding.service';

/**
 * A troca do e-mail de entrada pelo suporte (17/12/2026), em "Editar cliente"
 * do Super Admin: quem perdeu o e-mail ou a conta do Google ou da Microsoft.
 */
describe('UserOnboardingService.editClient: troca do e-mail de entrada', () => {
  const prisma = {
    user: { findFirst: jest.fn(), update: jest.fn() },
    company: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    customer: { findFirst: jest.fn(), update: jest.fn() },
    address: { update: jest.fn(), create: jest.fn() },
  };
  let service: UserOnboardingService;
  let adminHash: string;

  const dto = (email: string) => ({
    id: 'c-1',
    email,
    legalName: 'Gráfica X LTDA',
    document: '12345678000190',
    companyName: 'Gráfica X',
    userName: 'João',
    phone: '47999990000',
    password: 'senha-do-suporte',
  });

  const company = (owner: Record<string, unknown>) => ({
    id: 'c-1',
    cnpj: '12345678000190',
    address: [],
    customer: [
      {
        id: 'cust-1',
        email: 'joao@gmail.com',
        user: [{ id: 'u-1', email: 'joao@gmail.com', ...owner }],
      },
    ],
  });

  beforeAll(async () => {
    adminHash = await argon2.hash('senha-do-suporte');
  });

  beforeEach(() => {
    jest.resetAllMocks();
    service = new UserOnboardingService(prisma as any, {} as any, {} as any);
    // 1ª busca: quem edita; as seguintes: outro usuário com o e-mail novo
    prisma.user.findFirst
      .mockResolvedValueOnce({ id: 'admin-1', password: adminHash })
      .mockResolvedValue(null);
    prisma.customer.findFirst.mockResolvedValue(null);
  });

  const ownerUpdate = () =>
    prisma.user.update.mock.calls.find(([args]) => args.where.id === 'u-1')?.[0]
      .data;

  it('desliga o Google/Microsoft do e-mail antigo e, na conta sem senha, troca a senha aleatória (encerra as sessões)', async () => {
    prisma.company.findUnique.mockResolvedValue(
      company({ passwordSetAt: null }),
    );
    await service.editClient(dto('joao@novo.com.br') as any, 'admin-1');
    const data = ownerUpdate();
    expect(data.email).toBe('joao@novo.com.br');
    expect(data.identities).toEqual({ deleteMany: {} });
    expect(data.password).toMatch(/^\$argon2/);
    expect(await argon2.verify(data.password, '')).toBe(false);
  });

  it('na conta com senha, desliga o provedor e não mexe na senha', async () => {
    prisma.company.findUnique.mockResolvedValue(
      company({ passwordSetAt: new Date('2026-01-10') }),
    );
    await service.editClient(dto('joao@novo.com.br') as any, 'admin-1');
    const data = ownerUpdate();
    expect(data.identities).toEqual({ deleteMany: {} });
    expect(data.password).toBeUndefined();
  });

  it('sem troca de e-mail (só maiúsculas diferentes), nada do provedor muda', async () => {
    prisma.company.findUnique.mockResolvedValue(
      company({ passwordSetAt: null }),
    );
    await service.editClient(dto('joao@gmail.com') as any, 'admin-1');
    const data = ownerUpdate();
    expect(data.identities).toBeUndefined();
    expect(data.password).toBeUndefined();
  });

  it('recusa o e-mail que já é de outro usuário', async () => {
    prisma.company.findUnique.mockResolvedValue(
      company({ passwordSetAt: null }),
    );
    prisma.user.findFirst.mockReset();
    prisma.user.findFirst
      .mockResolvedValueOnce({ id: 'admin-1', password: adminHash })
      .mockResolvedValueOnce({ id: 'u-2' });
    await expect(
      service.editClient(dto('ocupado@empresa.com.br') as any, 'admin-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('recusa com a senha errada de quem edita', async () => {
    await expect(
      service.editClient(
        { ...dto('joao@novo.com.br'), password: 'errada' } as any,
        'admin-1',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
