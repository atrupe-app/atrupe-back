import {
  MODELO_AVISO,
  assuntoDoAviso,
  clienteDoAviso,
  erroDaMeta,
  numeroDoAviso,
  semVencidos,
  telefoneLegivel,
  variavelDoModelo,
} from './atendimento-avisos';

describe('aviso à equipe: partes sem estado', () => {
  it('o número vai no formato da Meta, com o 55 quando vem só com o DDD', () => {
    expect(numeroDoAviso('(47) 99262-1081')).toBe('5547992621081');
    expect(numeroDoAviso('47 3322-1100')).toBe('554733221100');
    expect(numeroDoAviso('+55 47 99262-1081')).toBe('5547992621081');
    expect(numeroDoAviso('+1 415 555 0100')).toBe('14155550100');
    expect(numeroDoAviso('55 99999-1234')).toBe('5555999991234');
    expect(numeroDoAviso('99262-1081')).toBeNull();
    expect(numeroDoAviso('')).toBeNull();
    expect(numeroDoAviso(null)).toBeNull();
  });

  it('o telefone aparece como a equipe lê', () => {
    expect(telefoneLegivel('5547992621081')).toBe('(47) 99262-1081');
    expect(telefoneLegivel('+554733221100')).toBe('(47) 3322-1100');
    expect(telefoneLegivel('14155550100')).toBe('+14155550100');
    expect(telefoneLegivel('')).toBeNull();
  });

  it('a variável do modelo não leva quebra de linha nem fica vazia', () => {
    expect(variavelDoModelo('linha 1\n\nlinha    2\t3')).toBe(
      'linha 1 linha 2 3',
    );
    expect(variavelDoModelo('   ')).toBe('não informado');
    expect(variavelDoModelo('a'.repeat(300), 50)).toHaveLength(50);
  });

  it('o assunto: o que aconteceu na falha e na volta do robô; nas outras passagens, o assunto da conversa', () => {
    expect(
      assuntoDoAviso({
        category: 'volta',
        reason:
          'o robô voltou: a pessoa escreveu fora do horário de atendimento',
        excerpt: 'oi, tem alguém aí?',
      }),
    ).toBe(
      'o robô voltou: a pessoa escreveu fora do horário de atendimento. A pessoa escreveu: oi, tem alguém aí?',
    );
    expect(assuntoDoAviso({ category: 'volta' })).toBe(
      'o robô voltou à conversa. A pessoa escreveu: não informado',
    );
    expect(assuntoDoAviso({ category: 'falha', excerpt: 'Teste' })).toBe(
      'o robô não conseguiu responder. A pessoa escreveu: Teste',
    );
    expect(
      assuntoDoAviso({
        category: 'pedido_da_pessoa',
        topic: 'boleto',
        excerpt: 'x',
      }),
    ).toBe('boleto');
    expect(
      assuntoDoAviso({ category: 'risco', topic: ' ', excerpt: 'urgente' }),
    ).toBe('urgente');
  });

  it('quem escreveu: nome e telefone, sem repetir o telefone que o Chatwoot põe como nome', () => {
    expect(
      clienteDoAviso({ name: 'Maicol', phone_number: '+5547999994148' }),
    ).toBe('Maicol, (47) 99999-4148');
    expect(
      clienteDoAviso({
        name: '+5547999994148',
        phone_number: '+5547999994148',
      }),
    ).toBe('(47) 99999-4148');
    expect(clienteDoAviso({ name: 'Ana', phone_number: null })).toBe('Ana');
    expect(clienteDoAviso(null)).toBe('não identificado');
  });

  it('o modelo não abre nem fecha com variável, que a Meta recusa', () => {
    expect(MODELO_AVISO.texto.trim().startsWith('{{')).toBe(false);
    expect(MODELO_AVISO.texto.trim().endsWith('}}')).toBe(false);
    expect(MODELO_AVISO.texto.match(/\{\{\d\}\}/g)).toEqual([
      '{{1}}',
      '{{2}}',
      '{{3}}',
    ]);
    expect(MODELO_AVISO.exemplo).toHaveLength(3);
  });

  it('o erro da Meta vira uma frase com o que fazer', () => {
    expect(erroDaMeta(400, { error: { code: 132001 } }).codigo).toBe(
      'modelo_nao_aprovado',
    );
    expect(erroDaMeta(401, { error: { code: 190 } }).codigo).toBe(
      'token_invalido',
    );
    expect(erroDaMeta(400, { error: { code: 131042 } }).codigo).toBe(
      'sem_pagamento',
    );
    const outro = erroDaMeta(400, {
      error: { code: 100, message: 'Invalid parameter' },
    });
    expect(outro).toEqual({
      codigo: 'meta_100',
      erro: 'A Meta recusou a mensagem: Invalid parameter',
    });
    expect(erroDaMeta(500, null).codigo).toBe('http_500');
  });

  it('a lista do lembrete guarda as conversas por 24 horas', () => {
    const agora = Date.parse('2026-12-09T22:00:00.000Z');
    const item = (desde: string) => ({
      conta: 7,
      conversa: 1,
      desde,
      lembrado: true,
      cliente: '',
      assunto: '',
    });
    expect(
      Object.keys(
        semVencidos(
          {
            velho: item('2026-12-08T21:59:00.000Z'),
            novo: item('2026-12-09T10:00:00.000Z'),
          },
          agora,
        ),
      ),
    ).toEqual(['novo']);
  });
});
