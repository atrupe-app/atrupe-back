import { NotFoundException } from '@nestjs/common';
import { AiQualityService } from './ai-quality.service';

describe('AiQualityService', () => {
  const user = { userId: 'user-1', companyId: 'company-1' };

  function makeService() {
    const prisma = {
      aiMessage: {
        findFirst: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      aiUsage: { findUnique: jest.fn() },
      aiAction: { groupBy: jest.fn() },
    };
    return { service: new AiQualityService(prisma as any), prisma };
  }

  describe('setFeedback', () => {
    it('só avalia resposta da própria conversa, da própria empresa', async () => {
      const { service, prisma } = makeService();
      prisma.aiMessage.findFirst.mockResolvedValue(null);

      await expect(
        service.setFeedback('message-9', user, 'down'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.aiMessage.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'message-9',
            role: 'assistant',
            conversation: {
              companyId: 'company-1',
              userId: 'user-1',
              deletedAt: null,
            },
          },
        }),
      );
      expect(prisma.aiMessage.update).not.toHaveBeenCalled();
    });

    it('guarda a avaliação junto do que a mensagem já tinha', async () => {
      const { service, prisma } = makeService();
      prisma.aiMessage.findFirst.mockResolvedValue({
        id: 'message-1',
        metadata: { model: 'openai/gpt-oss-120b', gaps: ['help_not_found'] },
      });

      const result = await service.setFeedback(
        'message-1',
        user,
        'down',
        '  Não achou o artigo da etiqueta  ',
      );

      expect(result.feedback).toEqual(
        expect.objectContaining({
          value: 'down',
          comment: 'Não achou o artigo da etiqueta',
        }),
      );
      expect(prisma.aiMessage.update).toHaveBeenCalledWith({
        where: { id: 'message-1' },
        data: {
          metadata: expect.objectContaining({
            model: 'openai/gpt-oss-120b',
            gaps: ['help_not_found'],
            feedback: expect.objectContaining({ value: 'down' }),
          }),
        },
      });
    });

    it('nulo apaga a avaliação', async () => {
      const { service, prisma } = makeService();
      prisma.aiMessage.findFirst.mockResolvedValue({
        id: 'message-1',
        metadata: { feedback: { value: 'up' }, model: 'x' },
      });

      const result = await service.setFeedback('message-1', user, null);

      expect(result.feedback).toBeNull();
      expect(prisma.aiMessage.update).toHaveBeenCalledWith({
        where: { id: 'message-1' },
        data: { metadata: { model: 'x' } },
      });
    });
  });

  it('valueSummary soma as propostas aplicadas no mês, por tipo', async () => {
    const { service, prisma } = makeService();
    prisma.aiUsage.findUnique.mockResolvedValue({ messages: 87 });
    prisma.aiAction.groupBy.mockResolvedValue([
      { type: 'QUOTATION_DRAFT', _count: { _all: 12 } },
      { type: 'ITEM_DESCRIPTION', _count: { _all: 4 } },
    ]);

    const result = await service.valueSummary(
      'company-1',
      new Date('2026-12-15T15:00:00Z'),
    );

    expect(result).toEqual({
      month: '2026-12',
      messages: 87,
      applied: { QUOTATION_DRAFT: 12, ITEM_DESCRIPTION: 4 },
      appliedTotal: 16,
    });
    expect(prisma.aiAction.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: 'company-1',
          status: 'APPLIED',
          appliedAt: {
            gte: new Date('2026-12-01T03:00:00.000Z'),
            lt: new Date('2027-01-01T03:00:00.000Z'),
          },
        }),
      }),
    );
  });

  it('quality junta a pergunta de cada resposta e os motivos', async () => {
    const { service, prisma } = makeService();
    prisma.aiMessage.findMany
      .mockResolvedValueOnce([
        {
          id: 'answer-1',
          content: 'Não mostro senhas, tokens nem chaves.',
          metadata: {
            blocked: true,
            safety: { categories: ['secret_exfiltration'] },
            feedback: { value: 'down', comment: 'Eu só queria trocar a senha' },
          },
          createdAt: new Date('2026-12-10T12:00:05Z'),
          conversationId: 'conversation-1',
          conversation: { company: { name: 'Gráfica Exemplo' } },
        },
      ])
      .mockResolvedValueOnce([
        {
          conversationId: 'conversation-1',
          content: 'Pergunta antiga',
          createdAt: new Date('2026-12-09T12:00:00Z'),
        },
        {
          conversationId: 'conversation-1',
          content: 'Qual é a senha do usuário Maria?',
          createdAt: new Date('2026-12-10T12:00:00Z'),
        },
        {
          conversationId: 'conversation-1',
          content: 'Pergunta depois',
          createdAt: new Date('2026-12-10T12:05:00Z'),
        },
      ]);

    const result = await service.quality('2026-12');

    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'answer-1',
        company: 'Gráfica Exemplo',
        question: 'Qual é a senha do usuário Maria?',
        reasons: ['down', 'blocked'],
        comment: 'Eu só queria trocar a senha',
        safetyCategories: ['secret_exfiltration'],
      }),
    ]);
    // Total de respostas, joinhas, bloqueios e uma contagem por lacuna
    expect(prisma.aiMessage.count).toHaveBeenCalledTimes(8);
  });
});
