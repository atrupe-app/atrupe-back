import {
  BadRequestException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AI_MEDIA_MAX_BYTES,
  AiMediaService,
  cleanTranscript,
} from './ai-media.service';

describe('AiMediaService', () => {
  const user = { userId: 'user-1', companyId: 'company-1' };
  const limits = { ai_messages_month: 300 };

  function makeService(content = '2 banners de 1,20 x 0,80 para sexta') {
    const provider = {
      complete: jest.fn(),
      completeMedia: jest.fn().mockResolvedValue({
        content,
        toolCalls: [],
        usage: { promptTokens: 900, completionTokens: 40, costUsd: 0.0002 },
      }),
    };
    const usage = {
      quota: jest.fn().mockResolvedValue({ used: 3, limit: 300 }),
      isExceeded: jest.fn().mockReturnValue(false),
      quotaExceeded: jest.fn(),
      reserveMessage: jest.fn().mockResolvedValue(undefined),
      releaseMessage: jest.fn().mockResolvedValue(undefined),
      recordTokens: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AiMediaService(provider as any, usage as any);
    return { service, provider, usage };
  }

  const file = (name: string, mimetype: string, bytes = 1024) => ({
    buffer: Buffer.alloc(bytes, 1),
    size: bytes,
    originalname: name,
    mimetype,
  });

  it('a recusa do modelo não vira texto do pedido', async () => {
    const { service, provider, usage } = makeService();
    provider.completeMedia.mockResolvedValue({
      content: 'Não posso ajudar com esse pedido.',
      toolCalls: [],
      refused: true,
    });

    await expect(
      service.transcribe(file('foto.png', 'image/png'), 'order', user, limits),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(usage.releaseMessage).toHaveBeenCalled();
  });

  it('o áudio do WhatsApp vai como OGG e volta como texto para conferir', async () => {
    const { service, provider, usage } = makeService();

    const result = await service.transcribe(
      file('PTT-20261215.ogg', 'audio/ogg; codecs=opus'),
      'order',
      user,
      limits,
    );

    expect(result).toEqual({
      kind: 'audio',
      text: '2 banners de 1,20 x 0,80 para sexta',
    });
    expect(provider.completeMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        media: expect.objectContaining({ kind: 'audio', format: 'ogg' }),
      }),
    );
    // Conta uma mensagem e soma os tokens
    expect(usage.reserveMessage).toHaveBeenCalledWith('company-1', limits);
    expect(usage.recordTokens).toHaveBeenCalled();
    expect(usage.releaseMessage).not.toHaveBeenCalled();
  });

  it('sem o tipo, a extensão decide (.opus e .m4a)', () => {
    const { service } = makeService();

    expect(
      service.mediaOf(file('audio.opus', 'application/octet-stream')),
    ).toEqual(expect.objectContaining({ kind: 'audio', format: 'ogg' }));
    expect(service.mediaOf(file('pedido.m4a', ''))).toEqual(
      expect.objectContaining({ kind: 'audio', format: 'm4a' }),
    );
  });

  it('a foto vai como data URL', () => {
    const { service } = makeService();

    const media = service.mediaOf(file('pedido.jpg', 'image/jpeg', 4));

    expect(media).toEqual({
      kind: 'image',
      dataUrl: `data:image/jpeg;base64,${Buffer.alloc(4, 1).toString('base64')}`,
    });
  });

  it('recusa o WebM, que o modelo não lê, sem gastar a cota', async () => {
    const { service, usage, provider } = makeService();

    await expect(
      service.transcribe(
        file('gravacao.webm', 'audio/webm'),
        'order',
        user,
        limits,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(usage.reserveMessage).not.toHaveBeenCalled();
    expect(provider.completeMedia).not.toHaveBeenCalled();
  });

  it('recusa arquivo acima de 4 MB', async () => {
    const { service } = makeService();

    await expect(
      service.transcribe(
        file('longo.wav', 'audio/wav', AI_MEDIA_MAX_BYTES + 1),
        'order',
        user,
        limits,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a foto só vale para o pedido, não para a pergunta do chat', async () => {
    const { service } = makeService();

    await expect(
      service.transcribe(file('print.png', 'image/png'), 'chat', user, limits),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sem fala no áudio: avisa e devolve a mensagem à cota', async () => {
    const { service, usage } = makeService('[vazio]');

    await expect(
      service.transcribe(file('mudo.wav', 'audio/wav'), 'order', user, limits),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(usage.releaseMessage).toHaveBeenCalledWith('company-1');
  });

  it('no chat a leitura não conta: quem conta é a pergunta', async () => {
    const { service, usage } = makeService('Tem algum pagamento atrasado?');

    await service.transcribe(file('a.wav', 'audio/wav'), 'chat', user, limits);

    expect(usage.reserveMessage).not.toHaveBeenCalled();
    // O custo continua somado
    expect(usage.recordTokens).toHaveBeenCalled();
  });

  it('no chat, falha e áudio mudo não devolvem mensagem que não contou', async () => {
    const mudo = makeService('[vazio]');
    await expect(
      mudo.service.transcribe(
        file('mudo.wav', 'audio/wav'),
        'chat',
        user,
        limits,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(mudo.usage.releaseMessage).not.toHaveBeenCalled();

    const fora = makeService();
    fora.provider.completeMedia.mockRejectedValue(new Error('fora do ar'));
    await expect(
      fora.service.transcribe(file('a.wav', 'audio/wav'), 'chat', user, limits),
    ).rejects.toThrow('fora do ar');
    expect(fora.usage.releaseMessage).not.toHaveBeenCalled();
  });

  it('no chat, a cota estourada também barra a leitura', async () => {
    const { service, usage, provider } = makeService();
    usage.isExceeded.mockReturnValue(true);
    usage.quotaExceeded.mockReturnValue(new HttpException('cota', 429));

    await expect(
      service.transcribe(file('a.wav', 'audio/wav'), 'chat', user, limits),
    ).rejects.toBeInstanceOf(HttpException);
    expect(provider.completeMedia).not.toHaveBeenCalled();
  });

  it('falha do provedor devolve a mensagem à cota', async () => {
    const { service, provider, usage } = makeService();
    provider.completeMedia.mockRejectedValue(new Error('fora do ar'));

    await expect(
      service.transcribe(file('a.mp3', 'audio/mpeg'), 'order', user, limits),
    ).rejects.toThrow('fora do ar');
    expect(usage.releaseMessage).toHaveBeenCalledWith('company-1');
  });

  it('cota estourada: nem chama o modelo', async () => {
    const { service, usage, provider } = makeService();
    usage.isExceeded.mockReturnValue(true);
    usage.quotaExceeded.mockReturnValue(new HttpException('cota', 429));

    await expect(
      service.transcribe(file('a.mp3', 'audio/mpeg'), 'order', user, limits),
    ).rejects.toBeInstanceOf(HttpException);
    expect(provider.completeMedia).not.toHaveBeenCalled();
  });

  it('cleanTranscript tira aspas e cercas e corta no limite do rascunho', () => {
    expect(cleanTranscript('"2 placas de PVC"')).toBe('2 placas de PVC');
    expect(cleanTranscript('```\n500 cartões\n```')).toBe('500 cartões');
    expect(cleanTranscript('  [VAZIO] ')).toBe('');
    expect(cleanTranscript('x'.repeat(5000))).toHaveLength(4000);
  });
});
