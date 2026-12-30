import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { AiMessage } from '../ai.types';
import { AiProviderChain } from './ai-provider-chain';
import { AiProviderError } from './ai-provider-error';

describe('AiProviderChain', () => {
  const answer = (model: string) => ({ content: 'Oi', toolCalls: [], model });

  function vendor(name: string, configured = true, audio = true) {
    return {
      name,
      isConfigured: jest.fn().mockReturnValue(configured),
      chatModel: jest.fn().mockReturnValue(`modelo-${name}`),
      accepts: jest.fn((media) => media.kind === 'image' || audio),
      complete: jest.fn().mockResolvedValue(answer(`modelo-${name}`)),
      completeMedia: jest.fn().mockResolvedValue(answer(`modelo-${name}`)),
    };
  }

  function make(configured: Record<string, boolean> = {}) {
    const vendors = {
      anthropic: vendor('anthropic', configured.anthropic, false),
      openai: vendor('openai', configured.openai),
      gemini: vendor('gemini', configured.gemini),
      openrouter: vendor('openrouter', configured.openrouter),
    };
    const config = {
      get: (key: string) =>
        ({
          'ai.providerOrder': ['anthropic', 'openai', 'gemini', 'openrouter'],
          'ai.audioProviderOrder': ['gemini', 'openai', 'openrouter'],
        })[key],
    };
    const chain = new AiProviderChain(
      config as any,
      vendors.anthropic as any,
      vendors.openai as any,
      vendors.gemini as any,
      vendors.openrouter as any,
    );
    return { chain, ...vendors };
  }

  const ask = (messages: AiMessage[] = [{ role: 'user', content: 'Oi' }]) => ({
    conversationId: 'c1',
    messages,
    tools: [],
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('pergunta ao primeiro e, com a resposta, não chama os outros', async () => {
    const { chain, anthropic, openai } = make();

    await expect(chain.complete(ask())).resolves.toMatchObject({
      content: 'Oi',
      provider: 'anthropic',
      modelAttempts: [{ model: 'modelo-anthropic', status: 'success' }],
    });
    expect(openai.complete).not.toHaveBeenCalled();
    expect(anthropic.complete).toHaveBeenCalledTimes(1);
  });

  it('só com a chave da OpenRouter, funciona como antes', async () => {
    const { chain } = make({
      anthropic: false,
      openai: false,
      gemini: false,
    });

    expect(chain.isConfigured()).toBe(true);
    await expect(chain.complete(ask())).resolves.toMatchObject({
      provider: 'openrouter',
    });
  });

  it('sem nenhuma chave, não está configurada e recusa', async () => {
    const { chain } = make({
      anthropic: false,
      openai: false,
      gemini: false,
      openrouter: false,
    });

    expect(chain.isConfigured()).toBe(false);
    await expect(chain.complete(ask())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('na falha, a mesma pergunta vai ao próximo, e a falha fica registrada', async () => {
    const { chain, anthropic, openai } = make();
    anthropic.complete.mockRejectedValue(
      new AiProviderError('overloaded', 'temporary', 529),
    );

    await expect(chain.complete(ask())).resolves.toMatchObject({
      provider: 'openai',
      modelAttempts: [
        { model: 'modelo-anthropic', status: 'error', statusCode: 529 },
        { model: 'modelo-openai', status: 'success' },
      ],
    });
    expect(openai.complete.mock.calls[0][0].messages).toEqual(ask().messages);
  });

  it('quem falhou descansa e depois volta ao lugar dele', async () => {
    jest.useFakeTimers();
    const { chain, anthropic, openai } = make();
    anthropic.complete.mockRejectedValueOnce(
      new AiProviderError('overloaded', 'temporary', 529),
    );

    await chain.complete(ask());
    await chain.complete(ask());
    expect(anthropic.complete).toHaveBeenCalledTimes(1);
    expect(openai.complete).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(61_000);
    await expect(chain.complete(ask())).resolves.toMatchObject({
      provider: 'anthropic',
    });
  });

  it('com todos descansando, tenta mesmo assim', async () => {
    const { chain, anthropic } = make({
      openai: false,
      gemini: false,
      openrouter: false,
    });
    anthropic.complete.mockRejectedValueOnce(
      new AiProviderError('sem saldo', 'account', 402),
    );

    await expect(chain.complete(ask())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(chain.complete(ask())).resolves.toMatchObject({
      provider: 'anthropic',
    });
  });

  it('no meio da pergunta com consulta, quem começou continua', async () => {
    const { chain, anthropic, gemini } = make();

    await expect(
      chain.complete(
        ask([
          { role: 'user', content: 'Quanto vendi?' },
          {
            role: 'assistant',
            content: '',
            tool_calls: [],
            native: { provider: 'gemini', content: {} },
          },
          { role: 'tool', content: '{}', tool_call_id: '1' },
        ]),
      ),
    ).resolves.toMatchObject({ provider: 'gemini' });
    expect(anthropic.complete).not.toHaveBeenCalled();
    expect(gemini.complete).toHaveBeenCalledTimes(1);
  });

  it('para de tentar quando o tempo da pessoa acabou', async () => {
    jest.useFakeTimers();
    const { chain, anthropic, openai, gemini } = make();
    const slow = (ms: number) => () => {
      jest.advanceTimersByTime(ms);
      return Promise.reject(new AiProviderError('timeout', 'temporary'));
    };
    anthropic.complete.mockImplementation(slow(60_000));
    openai.complete.mockImplementation(slow(38_000));

    await expect(chain.complete(ask())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(anthropic.complete.mock.calls[0][0].timeoutMs).toBe(60_000);
    expect(openai.complete.mock.calls[0][0].timeoutMs).toBe(40_000);
    expect(gemini.complete).not.toHaveBeenCalled();
  });

  it('o áudio vai ao Gemini, e a foto, ao primeiro da ordem', async () => {
    const { chain } = make();
    const media = (media: any) => ({
      conversationId: 'm1',
      instructions: 'Transcreva',
      media,
    });

    await expect(
      chain.completeMedia(media({ kind: 'audio', data: '', format: 'ogg' })),
    ).resolves.toMatchObject({ provider: 'gemini' });
    await expect(
      chain.completeMedia(media({ kind: 'image', dataUrl: '' })),
    ).resolves.toMatchObject({ provider: 'anthropic' });
  });

  it('o arquivo que o provedor não lê pula para quem lê', async () => {
    const { chain, gemini, openai } = make({ openrouter: false });
    gemini.accepts.mockReturnValue(false);
    openai.accepts.mockReturnValue(false);

    await expect(
      chain.completeMedia({
        conversationId: 'm1',
        instructions: '',
        media: { kind: 'audio', data: '', format: 'aiff' },
      }),
    ).rejects.toThrow('Não consegui ler o arquivo');
    expect(gemini.completeMedia).not.toHaveBeenCalled();
  });

  it('o status diz a ordem e quem tem chave, sem a chave', () => {
    const { chain } = make({ openai: false });

    expect(chain.status()).toEqual([
      { name: 'anthropic', configured: true, model: 'modelo-anthropic' },
      { name: 'openai', configured: false, model: 'modelo-openai' },
      { name: 'gemini', configured: true, model: 'modelo-gemini' },
      { name: 'openrouter', configured: true, model: 'modelo-openrouter' },
    ]);
  });
});
