import axios from 'axios';
import { AiMessage } from '../ai.types';
import { OpenAiProvider } from './openai-ai.provider';
import { REFUSAL_MESSAGE } from './ai-provider.interface';

jest.mock('axios');

describe('OpenAiProvider', () => {
  const post = (axios as jest.Mocked<typeof axios>).post;
  const values: Record<string, string> = {
    'ai.openai.apiKey': 'chave-de-teste',
    'ai.openai.baseUrl': 'https://api.openai.com/v1',
    'ai.openai.model': 'gpt-6.2-sol',
    'ai.openai.effort': 'medium',
    'ai.openai.transcriptionModel': 'gpt-transcribe',
  };
  const provider = new OpenAiProvider(
    { get: (key: string) => values[key] } as any,
    { get: () => values['ai.openai.apiKey'] } as any,
  );

  const question: AiMessage[] = [
    { role: 'system', content: 'Regras' },
    { role: 'user', content: 'Quanto vendi?' },
  ];
  const tools = [
    {
      type: 'function' as const,
      function: {
        name: 'sales',
        description: 'Vendas',
        parameters: { type: 'object', properties: {} },
      },
    },
  ];
  const ask = (messages: AiMessage[]) => ({
    conversationId: 'c1',
    messages,
    tools,
  });
  const reply = (output: unknown[], overrides = {}) => ({
    data: {
      status: 'completed',
      output,
      usage: {
        input_tokens: 5000,
        input_tokens_details: { cached_tokens: 4000, cache_write_tokens: 0 },
        output_tokens: 200,
      },
      ...overrides,
    },
  });
  const text = (value: string) => ({
    type: 'message',
    content: [{ type: 'output_text', text: value }],
  });

  beforeEach(() => post.mockReset());

  it('usa a Responses, sem guardar a conversa na OpenAI', async () => {
    post.mockResolvedValueOnce(reply([text('R$ 100,00.')]));

    const result = await provider.complete({
      ...ask(question),
      toolChoice: { type: 'function', function: { name: 'sales' } },
    });

    const [url, body, options] = post.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(body).toMatchObject({
      model: 'gpt-6.2-sol',
      instructions: 'Regras',
      input: [{ role: 'user', content: 'Quanto vendi?' }],
      reasoning: { effort: 'medium' },
      store: false,
      tool_choice: { type: 'function', name: 'sales' },
      tools: [{ type: 'function', name: 'sales', strict: false }],
    });
    expect(options.headers.Authorization).toBe('Bearer chave-de-teste');
    expect(result).toMatchObject({
      content: 'R$ 100,00.',
      toolCalls: [],
      usage: { promptTokens: 5000, completionTokens: 200 },
    });
    // 1000 × 2 + 4000 × 0,10 + 200 × 10, por milhão
    expect(result.usage.costUsd).toBeCloseTo(0.0044, 6);
  });

  it('devolve o raciocínio com a chamada e o resultado', async () => {
    const output = [
      { type: 'reasoning', id: 'rs_1', encrypted_content: 'x' },
      {
        type: 'function_call',
        id: 'fc_1',
        call_id: 'call_1',
        name: 'sales',
        arguments: '{"month":12}',
      },
    ];
    post.mockResolvedValueOnce(reply(output));
    post.mockResolvedValueOnce(reply([text('Pronto.')]));

    const first = await provider.complete(ask(question));
    expect(first.toolCalls).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'sales', arguments: '{"month":12}' },
      },
    ]);
    await provider.complete(
      ask([
        ...question,
        {
          role: 'assistant',
          content: '',
          tool_calls: first.toolCalls,
          native: first.native,
        },
        { role: 'tool', tool_call_id: 'call_1', content: '{"total":100}' },
      ]),
    );

    expect((post.mock.calls[1][1] as any).input).toEqual([
      { role: 'user', content: 'Quanto vendi?' },
      ...output,
      {
        type: 'function_call_output',
        call_id: 'call_1',
        output: '{"total":100}',
      },
    ]);
  });

  it('continua a consulta que outro provedor começou', async () => {
    post.mockResolvedValueOnce(reply([text('Pronto.')]));

    await provider.complete(
      ask([
        ...question,
        {
          role: 'assistant',
          content: 'Vou ver.',
          tool_calls: [
            {
              id: 't1',
              type: 'function',
              function: { name: 'sales', arguments: '{}' },
            },
          ],
          native: { provider: 'anthropic', content: [{ type: 'thinking' }] },
        },
        { role: 'tool', tool_call_id: 't1', content: '{}' },
      ]),
    );

    expect((post.mock.calls[0][1] as any).input.slice(1, 3)).toEqual([
      { role: 'assistant', content: 'Vou ver.' },
      { type: 'function_call', call_id: 't1', name: 'sales', arguments: '{}' },
    ]);
  });

  it('a recusa vira o aviso do Atrupe', async () => {
    post.mockResolvedValueOnce(
      reply([
        { type: 'message', content: [{ type: 'refusal', refusal: "I can't" }] },
      ]),
    );

    await expect(provider.complete(ask(question))).resolves.toMatchObject({
      content: REFUSAL_MESSAGE,
      refused: true,
    });
  });

  it('interrompida sem texto, passa ao próximo provedor', async () => {
    post.mockResolvedValueOnce(
      reply([], {
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
      }),
    );

    await expect(provider.complete(ask(question))).rejects.toMatchObject({
      kind: 'request',
      message: 'Resposta interrompida (max_output_tokens).',
    });
  });

  it('sem saldo é falha da conta, mesmo com HTTP 429', async () => {
    post.mockRejectedValueOnce({
      response: {
        status: 429,
        data: { error: { message: 'You exceeded your current quota.' } },
      },
    });

    await expect(provider.complete(ask(question))).rejects.toMatchObject({
      kind: 'account',
      statusCode: 429,
    });
  });

  it('transcreve o áudio em português pela rota própria', async () => {
    post.mockResolvedValueOnce({ data: { text: '2 banners' } });

    await expect(
      provider.completeMedia({
        conversationId: 'm1',
        instructions: '',
        media: { kind: 'audio', data: 'QUJD', format: 'ogg' },
      }),
    ).resolves.toMatchObject({ content: '2 banners', model: 'gpt-transcribe' });

    const [url, form] = post.mock.calls[0] as [string, FormData];
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(form.get('model')).toBe('gpt-transcribe');
    expect(form.get('languages[]')).toBe('pt');
    const file = form.get('file') as File;
    expect(file.name).toBe('audio.ogg');
    await expect(file.text()).resolves.toBe('ABC');
  });

  it('não aceita os formatos que a OpenAI não lê', () => {
    const audio = (format: string) =>
      provider.accepts({ kind: 'audio', data: '', format });
    expect(audio('ogg')).toBe(true);
    expect(audio('aac')).toBe(false);
    expect(
      provider.accepts({ kind: 'image', dataUrl: 'data:image/heic;base64,A' }),
    ).toBe(false);
  });
});
