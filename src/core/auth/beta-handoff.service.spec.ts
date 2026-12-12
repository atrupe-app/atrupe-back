import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

process.env.JWT_SECRET = 'segredo-de-teste';

import { BetaHandoffService, handoffSecret } from './beta-handoff.service';

describe('BetaHandoffService', () => {
  const jwt = new JwtService({
    secret: 'segredo-de-teste',
    signOptions: { expiresIn: '4h' },
  });
  const channel = {
    isBetaApi: jest.fn(),
    status: jest.fn(),
    assertChannel: jest.fn(),
  };
  const access = { assertLinked: jest.fn(), automationBlockOf: jest.fn() };
  const review = { assertNotUnderReview: jest.fn(), checkLogin: jest.fn() };
  const users = { findActiveById: jest.fn() };
  let service: BetaHandoffService;

  beforeEach(() => {
    jest.resetAllMocks();
    channel.isBetaApi.mockReturnValue(false);
    channel.status.mockResolvedValue({ enabled: true });
    service = new BetaHandoffService(
      jwt,
      channel as any,
      access as any,
      review as any,
      users as any,
    );
  });

  const read = (ticket: string) =>
    jwt.verify(ticket, { secret: handoffSecret(), audience: 'beta-handoff' });

  describe('no login', () => {
    const refused = new ConflictException({
      code: 'WRONG_CHANNEL_BETA',
      message: 'Sua empresa está no beta do Atrupe.',
    });

    it('a recusa de quem está no beta leva o ingresso, com o motivo', () => {
      const error = service.withTicket(refused, 'u-1', true) as any;
      expect(error).toBeInstanceOf(ConflictException);
      const body = error.getResponse();
      expect(body.code).toBe('WRONG_CHANNEL_BETA');
      const claims = read(body.ticket);
      expect(claims).toMatchObject({ sub: 'u-1', remember: true });
      expect(claims.exp - claims.iat).toBe(600);
    });

    it('a recusa de quem não está no beta segue sem ingresso', () => {
      const other = new ConflictException({ code: 'WRONG_CHANNEL_STABLE' });
      expect(service.withTicket(other, 'u-1', false)).toBe(other);
    });

    it('outro erro segue como veio', () => {
      const other = new Error('banco fora');
      expect(service.withTicket(other, 'u-1', false)).toBe(other);
    });

    it('o ingresso não vale como token de acesso', () => {
      const error = service.withTicket(refused, 'u-1', false) as any;
      const { ticket } = error.getResponse();
      expect(() => jwt.verify(ticket)).toThrow();
    });
  });

  describe('com a sessão aberta', () => {
    const session = () =>
      jwt.sign({ sub: 'u-1', companyId: 'c-1', employeeId: 'e-1' });

    it('dá o ingresso, que não passa do fim da sessão de origem', async () => {
      const token = session();
      const { ticket } = await service.issueFromSession(`Bearer ${token}`);
      expect(read(ticket)).toMatchObject({
        sub: 'u-1',
        until: (jwt.decode(token) as any).exp,
      });
      expect(access.assertLinked).toHaveBeenCalled();
      expect(review.assertNotUnderReview).toHaveBeenCalledWith('c-1');
    });

    it('recusa sem token, com token de fora e com um ingresso', async () => {
      const { ticket } = await service.issueFromSession(`Bearer ${session()}`);
      const forged = new JwtService({ secret: 'outro' }).sign({
        sub: 'u-1',
        companyId: 'c-1',
      });
      for (const header of [undefined, 'Bearer ', `Bearer ${forged}`, ticket]) {
        await expect(service.issueFromSession(header)).rejects.toThrow(
          UnauthorizedException,
        );
      }
    });

    it('recusa o Super Admin, que não tem empresa', async () => {
      const token = jwt.sign({ sub: 'u-1', companyId: null });
      await expect(service.issueFromSession(`Bearer ${token}`)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('recusa quem perdeu o vínculo com a empresa', async () => {
      access.assertLinked.mockRejectedValue(new UnauthorizedException());
      await expect(
        service.issueFromSession(`Bearer ${session()}`),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('recusa a empresa fora do beta, e quem já está na API do beta', async () => {
      channel.status.mockResolvedValue({ enabled: false });
      await expect(
        service.issueFromSession(`Bearer ${session()}`),
      ).rejects.toThrow(ConflictException);
      channel.status.mockResolvedValue({ enabled: true });
      channel.isBetaApi.mockReturnValue(true);
      await expect(
        service.issueFromSession(`Bearer ${session()}`),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('na API do beta', () => {
    const user = {
      id: 'u-1',
      email: 'ana@x.com',
      employee: [{ id: 'e-1', company: { id: 'c-1', name: 'Gráfica' } }],
      userRole: [],
    };
    const meta = { ip: '200.1.2.3', userAgent: 'Chrome', automation: false };
    const ticketOf = (claims: object = {}) =>
      jwt.sign(
        { sub: 'u-1', jti: Math.random().toString(36), ...claims },
        {
          secret: handoffSecret(),
          audience: 'beta-handoff',
          expiresIn: '10m',
        },
      );

    beforeEach(() => {
      channel.isBetaApi.mockReturnValue(true);
      access.automationBlockOf.mockResolvedValue(null);
      users.findActiveById.mockResolvedValue(user);
    });

    it('entra com as conferências do login', async () => {
      const entry = await service.redeem(ticketOf({ remember: true }), meta);
      expect(entry).toEqual({
        user,
        remember: true,
        expiresInSeconds: undefined,
      });
      expect(users.findActiveById).toHaveBeenCalledWith('u-1');
      expect(channel.assertChannel).toHaveBeenCalledWith('c-1');
      expect(review.checkLogin).toHaveBeenCalledWith(
        { email: 'ana@x.com', companyId: 'c-1', isSystemAdmin: false },
        meta,
      );
    });

    it('a sessão aberta por sessão acaba junto com a de origem', async () => {
      const until = Math.floor(Date.now() / 1000) + 3600;
      const entry = await service.redeem(ticketOf({ until }), meta);
      expect(entry.expiresInSeconds).toBeGreaterThan(3590);
      expect(entry.expiresInSeconds).toBeLessThanOrEqual(3600);
      await expect(
        service.redeem(ticketOf({ until: until - 7200 }), meta),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('o ingresso vale uma vez só', async () => {
      const ticket = ticketOf();
      await service.redeem(ticket, meta);
      await expect(service.redeem(ticket, meta)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('recusa o ingresso vencido, forjado e o token de acesso', async () => {
      const expired = jwt.sign(
        { sub: 'u-1', jti: 'x' },
        {
          secret: handoffSecret(),
          audience: 'beta-handoff',
          expiresIn: -1,
        },
      );
      const forged = jwt.sign(
        { sub: 'u-1', jti: 'x' },
        { secret: 'outro', audience: 'beta-handoff' },
      );
      const access = jwt.sign({ sub: 'u-1', jti: 'x' });
      for (const ticket of [expired, forged, access, '', undefined, {}]) {
        await expect(service.redeem(ticket, meta)).rejects.toThrow(
          UnauthorizedException,
        );
      }
      expect(users.findActiveById).not.toHaveBeenCalled();
    });

    it('fora da API do beta o ingresso não abre nada', async () => {
      channel.isBetaApi.mockReturnValue(false);
      await expect(service.redeem(ticketOf(), meta)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('recusa o usuário inativo', async () => {
      users.findActiveById.mockResolvedValue(null);
      await expect(service.redeem(ticketOf(), meta)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('recusa o bloqueado, o de fora do beta e o em análise', async () => {
      access.automationBlockOf.mockResolvedValueOnce({ definitive: false });
      await expect(service.redeem(ticketOf(), meta)).rejects.toThrow();
      channel.assertChannel.mockRejectedValueOnce(new ConflictException());
      await expect(service.redeem(ticketOf(), meta)).rejects.toThrow(
        ConflictException,
      );
      review.checkLogin.mockRejectedValueOnce(new ConflictException());
      await expect(service.redeem(ticketOf(), meta)).rejects.toThrow(
        ConflictException,
      );
    });
  });
});
