import axios from 'axios';
import { AiMessage, AiToolDefinition } from '../ai.types';
import { GeminiAiProvider } from './gemini-ai.provider';
import { REFUSAL_MESSAGE } from './ai-provider.interface';

jest.mock('axios');

describe('GeminiAiProvider', () => {
  const post = (axios as jest.Mocked<typeof axios>).post;
  const values: Record<string, string> = {
    'ai.gemini.apiKey': 'chave-de-teste',
    'ai.gemini.baseUrl': 'https://gemini.test/v1beta',
    'ai.gemini.model': 'gemini-4-hydrogen',
    'ai.gemini.mediaModel': 'gemini-3.5-flash-lite',
    'ai.gemini.effort': 'medium',
  };
  const provider = new GeminiAiProvider(
    { get: (key: string) => values[key] } as any,
    { get: () => values['ai.gemini.apiKey'] } as any,
  );

  const tool = (name: string, properties: object): AiToolDefinition => ({
    type: 'function',
    function: {
      name,
      description: name,
      parameters: { type: 'object', properties },
    },
  });
  const question: AiMessage[] = [
    { role: 'system', content: 'Regras' },
    { role: 'user', content: 'Quanto vendi?' },
  ];
  const ask = (messages: AiMessage[]) => ({
    conversationId: 'c1',
    messages,
    tools: [tool('sales', { month: { type: 'integer' } }), tool('today', {})],
  });
  const reply = (parts: unknown[], finishReason = 'STOP') => ({
    data: {
      candidates: [{ content: { role: 'model', parts }, finishReason }],
      usageMetadata: {
        promptTokenCount: 1000,
        candidatesTokenCount: 100,
        thoughtsTokenCount: 100,
      },
    },
  });
  const contentsOf = (call: number) =>
    (post.mock.calls[call][1] as any).contents;

  beforeEach(() => post.mockReset());

  it('manda a chave no cabeçalho, e não no endereço', async () => {
    post.mockResolvedValueOnce(
      reply([{ text: 'pensando', thought: true }, { text: 'R$ 100,00.' }]),
    );

    const result = await provider.complete({
      ...ask(question),
      toolChoice: { type: 'function', function: { name: 'sales' } },
    });

    const [url, body, options] = post.mock.calls[0];
    expect(url).toBe(
      'https://gemini.test/v1beta/models/gemini-4-hydrogen:generateContent',
    );
    expect(options.headers['x-goog-api-key']).toBe('chave-de-teste');
    expect(body).toMatchObject({
      systemInstruction: { parts: [{ text: 'Regras' }] },
      contents: [{ role: 'user', parts: [{ text: 'Quanto vendi?' }] }],
      toolConfig: {
        functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['sales'] },
      },
      generationConfig: { thinkingConfig: { thinkingLevel: 'medium' } },
    });
    // A API recusa a declaração com objeto vazio
    expect((body as any).tools[0].functionDeclarations).toEqual([
      expect.objectContaining({ name: 'sales', parameters: expect.anything() }),
      { name: 'today', description: 'today' },
    ]);
    expect(result).toMatchObject({
      content: 'R$ 100,00.',
      usage: { promptTokens: 1000, completionTokens: 200 },
    });
    // 1000 × 1,50 + 200 × 7,50, por milhão
    expect(result.usage.costUsd).toBeCloseTo(0.003, 6);
  });

  it('devolve a assinatura do raciocínio e o resultado da consulta', async () => {
    const parts = [
      {
        functionCall: { name: 'sales', args: { month: 12 } },
        thoughtSignature: 'assinatura',
      },
    ];
    post.mockResolvedValueOnce(reply(parts));
    post.mockResolvedValueOnce(reply([{ text: 'Pronto.' }]));

    const first = await provider.complete(ask(question));
    const [call] = first.toolCalls;
    expect(call.function).toEqual({ name: 'sales', arguments: '{"month":12}' });

    await provider.complete(
      ask([
        ...question,
        {
          role: 'assistant',
          content: '',
          tool_calls: first.toolCalls,
          native: first.native,
        },
        { role: 'tool', tool_call_id: call.id, content: '{"total":100}' },
      ]),
    );
    expect(contentsOf(1).slice(1)).toEqual([
      { role: 'model', parts },
      {
        role: 'user',
        parts: [
          {
            // O Gemini não deu id à chamada: o nosso não vai
            functionResponse: {
              name: 'sales',
              response: { result: { total: 100 } },
            },
          },
        ],
      },
    ]);
  });

  it('continua a consulta que outro provedor começou', async () => {
    post.mockResolvedValueOnce(reply([{ text: 'Pronto.' }]));

    await provider.complete(
      ask([
        ...question,
        {
          role: 'assistant',
          content: '',
          tool_calls: ['a', 'b'].map((id) => ({
            id,
            type: 'function' as const,
            function: { name: 'sales', arguments: '{"month":1}' },
          })),
          native: { provider: 'anthropic', content: [] },
        },
        { role: 'tool', tool_call_id: 'a', content: '{}' },
        { role: 'tool', tool_call_id: 'b', content: '{}' },
      ]),
    );

    expect(contentsOf(0)[1].parts).toEqual([
      {
        functionCall: { id: 'a', name: 'sales', args: { month: 1 } },
        thoughtSignature: 'skip_thought_signature_validator',
      },
      { functionCall: { id: 'b', name: 'sales', args: { month: 1 } } },
    ]);
    // Os dois resultados vão juntos
    expect(contentsOf(0)[2].parts).toHaveLength(2);
  });

  it('bloqueada por segurança, vira o aviso', async () => {
    post.mockResolvedValueOnce({
      data: { promptFeedback: { blockReason: 'SAFETY' } },
    });

    await expect(provider.complete(ask(question))).resolves.toMatchObject({
      content: REFUSAL_MESSAGE,
      refused: true,
    });
  });

  it('sem resposta aproveitável, passa ao próximo provedor', async () => {
    post.mockResolvedValueOnce(reply([], 'MALFORMED_FUNCTION_CALL'));

    await expect(provider.complete(ask(question))).rejects.toMatchObject({
      kind: 'request',
    });
  });

  it('chave inválida é falha da conta, mesmo com HTTP 400', async () => {
    post.mockRejectedValueOnce({
      response: {
        status: 400,
        data: { error: { message: 'API key not valid.' } },
      },
    });

    await expect(provider.complete(ask(question))).rejects.toMatchObject({
      kind: 'account',
    });
  });

  it('ouve o áudio com o modelo de mídia', async () => {
    post.mockResolvedValueOnce(reply([{ text: '2 banners de 1,20 x 0,80' }]));

    await expect(
      provider.completeMedia({
        conversationId: 'm1',
        instructions: 'Transcreva em algarismos',
        media: { kind: 'audio', data: 'QUJD', format: 'ogg' },
      }),
    ).resolves.toMatchObject({
      content: '2 banners de 1,20 x 0,80',
      model: 'gemini-3.5-flash-lite',
    });
    expect(contentsOf(0)[0].parts[1]).toEqual({
      inlineData: { mimeType: 'audio/ogg', data: 'QUJD' },
    });
  });
});
