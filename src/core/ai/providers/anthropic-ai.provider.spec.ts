import { AiMessage, AiToolDefinition } from '../ai.types';
import { AnthropicAiProvider, replayable } from './anthropic-ai.provider';
import { REFUSAL_MESSAGE } from './ai-provider.interface';

const create = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn(() => ({ beta: { messages: { create } } })),
}));

describe('AnthropicAiProvider', () => {
  const values: Record<string, string> = {
    'ai.anthropic.apiKey': 'chave-de-teste',
    'ai.anthropic.model': 'claude-opus-5-6',
    'ai.anthropic.effort': 'medium',
  };
  const provider = (overrides: Record<string, string> = {}) =>
    new AnthropicAiProvider(
      { get: (key: string) => ({ ...values, ...overrides })[key] } as any,
      {
        get: () => ({ ...values, ...overrides })['ai.anthropic.apiKey'],
      } as any,
    );

  const tool = (name: string): AiToolDefinition => ({
    type: 'function',
    function: {
      name,
      description: `Consulta ${name}`,
      parameters: { type: 'object', properties: {} },
    },
  });
  const reply = (overrides: Record<string, unknown> = {}) => ({
    model: 'claude-opus-5-6',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: 'Você vendeu R$ 100,00.' }],
    usage: {
      input_tokens: 1000,
      cache_read_input_tokens: 4000,
      cache_creation_input_tokens: 0,
      output_tokens: 200,
    },
    ...overrides,
  });
  const ask = (messages: AiMessage[]) => ({
    conversationId: 'c1',
    messages,
    tools: [tool('sales'), tool('clients')],
  });
  const question: AiMessage[] = [
    { role: 'system', content: 'Regras' },
    { role: 'user', content: 'Quanto vendi?' },
  ];

  beforeEach(() => create.mockReset().mockResolvedValue(reply()));

  it('manda a pergunta com as regras, as ferramentas e o modelo de reserva', async () => {
    const result = await provider().complete({
      ...ask(question),
      timeoutMs: 40_000,
    });

    const [body, options] = create.mock.calls[0];
    expect(body).toMatchObject({
      model: 'claude-opus-5-6',
      system: 'Regras',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Quanto vendi?' }] },
      ],
      output_config: { effort: 'medium' },
      fallbacks: 'default',
      betas: ['server-side-fallback-2026-07-01'],
    });
    // Os modelos atuais recusam temperatura e ferramenta obrigatória
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('tool_choice');
    // Só a última ferramenta marca o cache, que vale para todas
    expect(body.tools[0]).not.toHaveProperty('cache_control');
    expect(body.tools[1]).toMatchObject({
      name: 'clients',
      input_schema: { type: 'object', properties: {} },
      cache_control: { type: 'ephemeral' },
    });
    expect(options).toEqual({ timeout: 40_000, maxRetries: 0 });
    expect(result).toMatchObject({
      content: 'Você vendeu R$ 100,00.',
      toolCalls: [],
      model: 'claude-opus-5-6',
      usage: { promptTokens: 5000, completionTokens: 200 },
    });
    // 1000 × 4 + 4000 × 0,20 + 200 × 20, por milhão
    expect(result.usage.costUsd).toBeCloseTo(0.0088, 6);
  });

  it('devolve o raciocínio igual e os resultados do passo numa mensagem só', async () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 'assinatura' },
      { type: 'tool_use', id: 't1', name: 'sales', input: { month: 12 } },
      { type: 'tool_use', id: 't2', name: 'clients', input: {} },
    ];
    create.mockResolvedValueOnce(reply({ stop_reason: 'tool_use', content }));
    const service = provider();

    const first = await service.complete(ask(question));
    expect(first.toolCalls).toEqual([
      {
        id: 't1',
        type: 'function',
        function: { name: 'sales', arguments: '{"month":12}' },
      },
      {
        id: 't2',
        type: 'function',
        function: { name: 'clients', arguments: '{}' },
      },
    ]);

    await service.complete(
      ask([
        ...question,
        {
          role: 'assistant',
          content: first.content,
          tool_calls: first.toolCalls,
          native: first.native,
        },
        { role: 'tool', tool_call_id: 't1', content: '{"total":100}' },
        { role: 'tool', tool_call_id: 't2', content: '[]' },
      ]),
    );
    expect(create.mock.calls[1][0].messages.slice(1)).toEqual([
      { role: 'assistant', content },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: '{"total":100}' },
          { type: 'tool_result', tool_use_id: 't2', content: '[]' },
        ],
      },
    ]);
  });

  it('continua a consulta que outro provedor começou', async () => {
    await provider().complete(
      ask([
        ...question,
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_1',
              type: 'function',
              function: { name: 'sales', arguments: '{"month":12}' },
            },
          ],
          native: { provider: 'openai', content: [{ type: 'reasoning' }] },
        },
        { role: 'tool', tool_call_id: 'call_1', content: '{}' },
      ]),
    );

    expect(create.mock.calls[0][0].messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'call_1', name: 'sales', input: { month: 12 } },
      ],
    });
  });

  it('o histórico cortado numa resposta começa na pergunta seguinte', async () => {
    await provider().complete(
      ask([
        { role: 'system', content: 'Regras' },
        { role: 'assistant', content: 'Resposta antiga' },
        { role: 'user', content: 'E ontem?' },
      ]),
    );

    expect(create.mock.calls[0][0].messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'E ontem?' }] },
    ]);
  });

  it('a ferramenta obrigatória vira instrução', async () => {
    await provider().complete({
      ...ask(question),
      toolChoice: { type: 'function', function: { name: 'sales' } },
    });

    expect(create.mock.calls[0][0].system).toContain(
      'Responda chamando a ferramenta sales.',
    );
  });

  it('o Haiku vai sem o modelo de reserva, que ele não tem', async () => {
    await provider({ 'ai.anthropic.model': 'claude-haiku-5-5' }).complete(
      ask(question),
    );

    expect(create.mock.calls[0][0]).not.toHaveProperty('fallbacks');
  });

  it('a recusa vira um aviso, e não a chamada de ferramenta', async () => {
    create.mockResolvedValueOnce(
      reply({
        stop_reason: 'refusal',
        content: [{ type: 'tool_use', id: 't1', name: 'sales', input: {} }],
      }),
    );

    await expect(provider().complete(ask(question))).resolves.toMatchObject({
      content: REFUSAL_MESSAGE,
      toolCalls: [],
      refused: true,
    });
  });

  it('cortada no teto: o texto serve, a chamada pela metade não', async () => {
    create.mockResolvedValueOnce(reply({ stop_reason: 'max_tokens' }));
    await expect(provider().complete(ask(question))).resolves.toMatchObject({
      content: 'Você vendeu R$ 100,00.',
      toolCalls: [],
    });

    create.mockResolvedValueOnce(
      reply({
        stop_reason: 'max_tokens',
        content: [{ type: 'tool_use', id: 't1', name: 'sales', input: {} }],
      }),
    );
    await expect(provider().complete(ask(question))).rejects.toMatchObject({
      kind: 'request',
    });
  });

  it.each([
    [401, 'invalid x-api-key', 'account'],
    [400, 'Your credit balance is too low', 'account'],
    [529, 'Overloaded', 'temporary'],
    [400, 'messages.1: unexpected field', 'request'],
  ])('HTTP %i (%s) é falha de %s', async (status, message, kind) => {
    create.mockRejectedValueOnce(Object.assign(new Error(message), { status }));

    await expect(provider().complete(ask(question))).rejects.toMatchObject({
      kind,
      statusCode: status,
    });
  });

  it('lê a foto e não aceita áudio nem HEIC', async () => {
    const service = provider();
    expect(service.accepts({ kind: 'audio', data: '', format: 'wav' })).toBe(
      false,
    );
    expect(
      service.accepts({ kind: 'image', dataUrl: 'data:image/heic;base64,AA' }),
    ).toBe(false);

    await service.completeMedia({
      conversationId: 'm1',
      instructions: 'Transcreva',
      media: { kind: 'image', dataUrl: 'data:image/png;base64,QUJD' },
    });
    expect(create.mock.calls[0][0].messages[0].content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'QUJD' },
    });
  });

  it('com a troca de modelo no meio, o raciocínio de antes não volta', () => {
    const blocks = [
      { type: 'thinking' },
      { type: 'text', text: 'Vou ver.' },
      { type: 'tool_use', id: 'a' },
      { type: 'fallback' },
      { type: 'thinking' },
      { type: 'tool_use', id: 'b' },
    ];
    expect(replayable(blocks as any)).toEqual([
      blocks[1],
      blocks[3],
      blocks[4],
      blocks[5],
    ]);
  });
});
