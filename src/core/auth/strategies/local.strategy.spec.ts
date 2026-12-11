process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';

import { Test, TestingModule } from '@nestjs/testing';
import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { LocalStrategy } from './local.strategy';
import { AuthService } from '../auth.service';
import { BetaChannelService } from '../beta-channel.service';
import { BetaHandoffService } from '../beta-handoff.service';
import { AccountReviewService } from '../../signup-protection/account-review.service';

/** A requisição do login, como o servidor do front a repassa. */
const req = {
  headers: {
    'x-user-ip': '200.1.2.3',
    'x-user-agent': 'Mozilla/5.0 Chrome/120',
  },
};

describe('LocalStrategy', () => {
  let strategy: LocalStrategy;
  let authService: jest.Mocked<Pick<AuthService, 'validateUser'>>;
  let betaChannel: { assertChannel: jest.Mock };
  let accountReview: { checkLogin: jest.Mock };
  let betaHandoff: { withTicket: jest.Mock };

  beforeEach(async () => {
    betaChannel = { assertChannel: jest.fn().mockResolvedValue(undefined) };
    accountReview = { checkLogin: jest.fn().mockResolvedValue(undefined) };
    betaHandoff = { withTicket: jest.fn((error) => error) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LocalStrategy,
        {
          provide: AuthService,
          useValue: { validateUser: jest.fn() },
        },
        { provide: BetaChannelService, useValue: betaChannel },
        { provide: AccountReviewService, useValue: accountReview },
        { provide: BetaHandoffService, useValue: betaHandoff },
      ],
    }).compile();

    strategy = module.get<LocalStrategy>(LocalStrategy);
    authService = module.get(AuthService);
  });

  it('confere a versão pela primeira empresa do usuário', async () => {
    const user = {
      id: 'u-1',
      email: 'user@test.com',
      employee: [{ company: { id: 'c-1' } }],
    };
    (authService.validateUser as jest.Mock).mockResolvedValue(user);

    await strategy.validate(req, 'user@test.com', 'senha123');

    expect(betaChannel.assertChannel).toHaveBeenCalledWith('c-1');
  });

  it('recusa a entrada na versão errada', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue({
      id: 'u-1',
      employee: [{ company: { id: 'c-1' } }],
    });
    betaChannel.assertChannel.mockRejectedValue(
      new ConflictException({ code: 'WRONG_CHANNEL_BETA' }),
    );

    await expect(
      strategy.validate(req, 'user@test.com', 'senha'),
    ).rejects.toThrow(ConflictException);
  });

  it('a recusa de quem está no beta leva o ingresso, com o "Continuar conectado"', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue({
      id: 'u-1',
      employee: [{ company: { id: 'c-1' } }],
    });
    const refused = new ConflictException({ code: 'WRONG_CHANNEL_BETA' });
    const withTicket = new ConflictException({
      code: 'WRONG_CHANNEL_BETA',
      ticket: 'ingresso',
    });
    betaChannel.assertChannel.mockRejectedValue(refused);
    betaHandoff.withTicket.mockReturnValue(withTicket);

    await expect(
      strategy.validate(
        { ...req, body: { remember: true } },
        'user@test.com',
        'senha',
      ),
    ).rejects.toBe(withTicket);
    expect(betaHandoff.withTicket).toHaveBeenCalledWith(refused, 'u-1', true);
  });

  it('com a senha errada não diz nada sobre a versão', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue(null);

    await expect(strategy.validate(req, 'user@test.com', 'x')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(betaChannel.assertChannel).not.toHaveBeenCalled();
  });

  it('deve estar definido', () => {
    expect(strategy).toBeDefined();
  });

  it('deve retornar o usuário quando as credenciais são válidas', async () => {
    const user = { id: 'u-1', email: 'user@test.com' };
    (authService.validateUser as jest.Mock).mockResolvedValue(user);

    const result = await strategy.validate(req, 'user@test.com', 'senha123');

    expect(result).toEqual(user);
    expect(authService.validateUser).toHaveBeenCalledWith(
      'user@test.com',
      'senha123',
    );
  });

  it('deve lançar UnauthorizedException quando credenciais são inválidas', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue(null);

    await expect(
      strategy.validate(req, 'user@test.com', 'senhaErrada'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('deve lançar UnauthorizedException quando usuário não existe', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue(null);

    await expect(
      strategy.validate(req, 'naoexiste@test.com', 'qualquersenha'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('confere a conta em análise pela empresa do login, com o navegador repassado', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue({
      id: 'u-1',
      email: 'user@test.com',
      employee: [{ company: { id: 'c-1' } }],
    });

    await strategy.validate(req, 'user@test.com', 'senha123');

    expect(accountReview.checkLogin).toHaveBeenCalledWith(
      { email: 'user@test.com', companyId: 'c-1', isSystemAdmin: false },
      expect.objectContaining({
        ip: '200.1.2.3',
        userAgent: 'Mozilla/5.0 Chrome/120',
      }),
    );
  });

  it('recusa a conta bloqueada para análise', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue({
      id: 'u-1',
      email: 'user@test.com',
      employee: [{ company: { id: 'c-1' } }],
    });
    accountReview.checkLogin.mockRejectedValue(
      new ForbiddenException({ code: 'ACCOUNT_UNDER_REVIEW' }),
    );

    await expect(
      strategy.validate(req, 'user@test.com', 'senha123'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('com a senha errada não diz nada sobre a análise', async () => {
    (authService.validateUser as jest.Mock).mockResolvedValue(null);

    await expect(strategy.validate(req, 'user@test.com', 'x')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(accountReview.checkLogin).not.toHaveBeenCalled();
  });
});
