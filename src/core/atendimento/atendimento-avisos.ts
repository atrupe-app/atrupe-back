/**
 * O aviso à equipe pelo WhatsApp quando o robô passa uma conversa para uma
 * pessoa (pedido de 09/12/2026: as conversas passadas ficavam horas sem
 * resposta). O superadmin cadastra os números; o aviso sai pelo número oficial
 * do atendimento, com um modelo de mensagem aprovado pela Meta, a qualquer
 * hora, e um lembrete sai se ninguém da equipe responder em 30 minutos.
 *
 * Aqui ficam as partes sem estado: os números, o texto do modelo e a conversa
 * com a Meta (Graph API). O serviço guarda o resto.
 */

/**
 * O modelo que o sistema pede à Meta. As variáveis não podem abrir nem fechar
 * o texto (a Meta recusa), e por isso o texto termina numa frase fixa.
 */
export const MODELO_AVISO = {
  nome: 'atendimento_equipe_chamada',
  idioma: 'pt_BR',
  categoria: 'UTILITY',
  texto:
    'Atendimento Atrupe: uma conversa está esperando a equipe.\n\n' +
    'Cliente: {{1}}\n' +
    'Assunto: {{2}}\n' +
    'Abrir no painel: {{3}}\n\n' +
    'Aviso automático, não responda esta mensagem.',
  exemplo: [
    'Maria, (47) 99999-0000',
    'dúvida sobre a nota fiscal',
    'https://atendimento.atrupe.com.br/app/accounts/2/conversations/1',
  ],
} as const;

/** Sem resposta de uma pessoa nesse tempo depois do aviso, sai o lembrete. */
export const LEMBRETE_APOS_MIN = 30;
/** Um aviso por conversa nesse intervalo: o robô pode passar a mesma conversa de novo. */
export const INTERVALO_POR_CONVERSA_MIN = 30;
/** Quanto tempo uma conversa avisada fica na lista do lembrete. */
export const GUARDA_HORAS = 24;
export const MAX_NUMEROS = 10;

export interface NumeroAviso {
  nome: string;
  numero: string;
}

export interface AvisosEquipe {
  numeros: NumeroAviso[];
}

/** Uma conversa avisada, esperando a resposta de uma pessoa da equipe. */
export interface AvisoPendente {
  conta: number;
  conversa: number;
  desde: string;
  lembrado: boolean;
  cliente: string;
  assunto: string;
}

export interface ResultadoEnvio {
  numero: string;
  ok: boolean;
  erro?: string;
  codigo?: string;
}

export interface UltimoEnvio {
  em: string;
  tipo: 'aviso' | 'lembrete' | 'teste';
  conversa: number | null;
  resultados: ResultadoEnvio[];
}

export interface RegistroAvisos {
  pendentes: Record<string, AvisoPendente>;
  ultimo: UltimoEnvio | null;
}

/** O número oficial do atendimento, como a Meta conhece. */
export interface CanalOficial {
  phoneNumberId: string;
  wabaId: string | null;
  token: string;
}

export type SituacaoModelo =
  | 'aprovado'
  | 'em_analise'
  | 'recusado'
  | 'pausado'
  | 'nao_encontrado';

type Fetch = typeof fetch;

const PRAZO_MS = 10_000;

function graph(path: string) {
  const versao = process.env.WHATSAPP_GRAPH_VERSION?.trim() || 'v23.0';
  return `https://graph.facebook.com/${versao}/${path}`;
}

/**
 * O número como a Meta espera: só dígitos, com o código do país. Escrito com
 * "+", já traz o país; sem ele, 10 ou 11 dígitos são um número do Brasil com o
 * DDD.
 */
export function numeroDoAviso(valor: unknown): string | null {
  const texto = String(valor ?? '').trim();
  const digitos = texto.replace(/\D/g, '');
  if (texto.startsWith('+')) {
    return digitos.length >= 10 && digitos.length <= 15 ? digitos : null;
  }
  if (digitos.length === 10 || digitos.length === 11) return `55${digitos}`;
  if (digitos.length >= 12 && digitos.length <= 15) return digitos;
  return null;
}

/** (47) 99262-1081 para um número do Brasil; +<dígitos> para os outros. */
export function telefoneLegivel(valor: unknown): string | null {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  if (!digitos) return null;
  if (
    digitos.startsWith('55') &&
    (digitos.length === 12 || digitos.length === 13)
  ) {
    const ddd = digitos.slice(2, 4);
    const resto = digitos.slice(4);
    return `(${ddd}) ${resto.slice(0, -4)}-${resto.slice(-4)}`;
  }
  return `+${digitos}`;
}

/**
 * Uma variável do modelo: a Meta recusa quebra de linha, tabulação e mais de
 * quatro espaços seguidos, e não aceita variável vazia.
 */
export function variavelDoModelo(texto: unknown, maximo = 200): string {
  const limpo = String(texto ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!limpo) return 'não informado';
  return limpo.length > maximo ? `${limpo.slice(0, maximo - 1)}…` : limpo;
}

/**
 * O assunto do aviso, pelo evento do robô (rota events). Na falha e na volta
 * do robô (a equipe não respondeu a pessoa a tempo), o assunto diz o que
 * aconteceu e o que a pessoa escreveu; nas outras passagens, o assunto que o
 * robô deu à conversa.
 */
export function assuntoDoAviso(evento: {
  category?: string | null;
  topic?: string | null;
  reason?: string | null;
  excerpt?: string | null;
}): string {
  const trecho = String(evento.excerpt ?? '').trim();
  const escreveu = `A pessoa escreveu: ${trecho || 'não informado'}`;
  if (evento.category === 'falha') {
    return `o robô não conseguiu responder. ${escreveu}`;
  }
  if (evento.category === 'volta') {
    const motivo = String(evento.reason ?? '').trim();
    return `${motivo || 'o robô voltou à conversa'}. ${escreveu}`;
  }
  return String(evento.topic ?? '').trim() || trecho;
}

/** Quem escreveu, como a equipe reconhece: o nome e o telefone. */
export function clienteDoAviso(
  remetente:
    | { name?: string | null; phone_number?: string | null }
    | null
    | undefined,
): string {
  const telefone = telefoneLegivel(remetente?.phone_number);
  const nome = String(remetente?.name ?? '').trim();
  // Sem nome no WhatsApp, o Chatwoot põe o próprio telefone como nome.
  const digitosDoNome = nome.replace(/\D/g, '');
  const soTelefone =
    Boolean(digitosDoNome) &&
    digitosDoNome === String(remetente?.phone_number ?? '').replace(/\D/g, '');
  const nomeDeVerdade = soTelefone ? '' : nome;
  if (nomeDeVerdade && telefone) return `${nomeDeVerdade}, ${telefone}`;
  return nomeDeVerdade || telefone || 'não identificado';
}

export function linkDaConversa(
  painel: string,
  conta: number,
  conversa: number,
): string {
  return `${painel.replace(/\/+$/, '')}/app/accounts/${conta}/conversations/${conversa}`;
}

/** O erro da Meta numa frase para o superadmin, com o que fazer. */
export function erroDaMeta(
  status: number,
  corpo: unknown,
): { codigo: string; erro: string } {
  const falha = (corpo as { error?: Record<string, unknown> } | null)?.error;
  const codigo = Number(falha?.code);
  const mensagem = String(
    (falha?.error_data as { details?: string } | undefined)?.details ??
      falha?.message ??
      '',
  ).slice(0, 200);
  if (status === 401 || codigo === 190) {
    return {
      codigo: 'token_invalido',
      erro: 'A Meta recusou o token do número oficial. Troque o token na tela do WhatsApp do suporte.',
    };
  }
  if (codigo === 10 || codigo === 200 || status === 403) {
    return {
      codigo: 'sem_permissao',
      erro: 'O token do número oficial não tem permissão para isto na Meta. Gere o token do usuário do sistema com whatsapp_business_messaging e whatsapp_business_management.',
    };
  }
  if (codigo === 132001) {
    return {
      codigo: 'modelo_nao_aprovado',
      erro: 'O modelo da mensagem ainda não foi aprovado pela Meta, ou não existe. Peça o modelo nesta tela e espere a aprovação.',
    };
  }
  if (codigo === 132015 || codigo === 132016) {
    return {
      codigo: 'modelo_pausado',
      erro: 'A Meta pausou ou desativou o modelo da mensagem. Veja o motivo no WhatsApp Manager.',
    };
  }
  if (codigo === 131042) {
    return {
      codigo: 'sem_pagamento',
      erro: 'A conta do WhatsApp Business está sem forma de pagamento na Meta. Cadastre um cartão no WhatsApp Manager.',
    };
  }
  if (codigo === 131030) {
    return {
      codigo: 'numero_nao_permitido',
      erro: 'O app da Meta está em modo de teste e este número não está na lista de permitidos.',
    };
  }
  if (codigo === 131026) {
    return {
      codigo: 'nao_entregue',
      erro: 'A Meta não entregou a mensagem a este número. Confira se ele tem WhatsApp.',
    };
  }
  if (codigo === 131031) {
    return {
      codigo: 'conta_bloqueada',
      erro: 'A Meta bloqueou a conta do número oficial. Veja o aviso no WhatsApp Manager.',
    };
  }
  return {
    codigo: Number.isFinite(codigo) ? `meta_${codigo}` : `http_${status}`,
    erro: `A Meta recusou a mensagem${mensagem ? `: ${mensagem}` : '.'}`,
  };
}

async function chamarMeta(
  fetchImpl: Fetch,
  url: string,
  token: string,
  corpo?: unknown,
): Promise<{ status: number; json: unknown }> {
  const resposta = await fetchImpl(url, {
    method: corpo === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(PRAZO_MS),
  });
  const json = await resposta.json().catch(() => null);
  return { status: resposta.status, json };
}

/** Manda o modelo a um número. Nunca lança: a falha volta como resultado. */
export async function enviarModelo({
  canal,
  para,
  variaveis,
  fetchImpl = fetch,
}: {
  canal: CanalOficial;
  para: string;
  variaveis: string[];
  fetchImpl?: Fetch;
}): Promise<ResultadoEnvio> {
  try {
    const { status, json } = await chamarMeta(
      fetchImpl,
      graph(`${encodeURIComponent(canal.phoneNumberId)}/messages`),
      canal.token,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: para,
        type: 'template',
        template: {
          name: MODELO_AVISO.nome,
          language: { code: MODELO_AVISO.idioma },
          components: [
            {
              type: 'body',
              parameters: variaveis.map((text) => ({ type: 'text', text })),
            },
          ],
        },
      },
    );
    if (status < 300) return { numero: para, ok: true };
    const { codigo, erro } = erroDaMeta(status, json);
    return { numero: para, ok: false, erro, codigo };
  } catch (error) {
    return {
      numero: para,
      ok: false,
      codigo: 'sem_resposta',
      erro: `A Meta não respondeu (${(error as Error).name === 'TimeoutError' ? 'tempo esgotado' : (error as Error).message}).`,
    };
  }
}

const SITUACOES: Record<string, SituacaoModelo> = {
  APPROVED: 'aprovado',
  PENDING: 'em_analise',
  IN_APPEAL: 'em_analise',
  REJECTED: 'recusado',
  PAUSED: 'pausado',
  DISABLED: 'pausado',
};

/** Em que pé está o modelo na Meta. Lança quando a Meta não responde. */
export async function situacaoDoModelo({
  canal,
  fetchImpl = fetch,
}: {
  canal: CanalOficial;
  fetchImpl?: Fetch;
}): Promise<SituacaoModelo> {
  if (!canal.wabaId) throw new Error('sem a conta do WhatsApp Business');
  const query = new URLSearchParams({
    name: MODELO_AVISO.nome,
    fields: 'name,status,language',
  });
  const { status, json } = await chamarMeta(
    fetchImpl,
    graph(`${encodeURIComponent(canal.wabaId)}/message_templates?${query}`),
    canal.token,
  );
  if (status >= 300) {
    const { codigo, erro } = erroDaMeta(status, json);
    throw Object.assign(new Error(erro), { code: codigo });
  }
  const modelos =
    (
      json as {
        data?: Array<{ name?: string; language?: string; status?: string }>;
      }
    )?.data ?? [];
  const nosso = modelos.find(
    (item) =>
      item.name === MODELO_AVISO.nome && item.language === MODELO_AVISO.idioma,
  );
  return nosso
    ? (SITUACOES[String(nosso.status)] ?? 'pausado')
    : 'nao_encontrado';
}

/**
 * Pede o modelo à Meta, que analisa antes de liberar (em geral em minutos). Um
 * modelo com o mesmo nome e idioma já pedido não é erro.
 */
export async function pedirModelo({
  canal,
  fetchImpl = fetch,
}: {
  canal: CanalOficial;
  fetchImpl?: Fetch;
}): Promise<{ ok: boolean; codigo?: string; erro?: string }> {
  if (!canal.wabaId) {
    return {
      ok: false,
      codigo: 'sem_waba',
      erro: 'O número oficial foi ligado sem o ID da conta do WhatsApp Business. Conecte o número de novo com esse ID.',
    };
  }
  try {
    const { status, json } = await chamarMeta(
      fetchImpl,
      graph(`${encodeURIComponent(canal.wabaId)}/message_templates`),
      canal.token,
      {
        name: MODELO_AVISO.nome,
        language: MODELO_AVISO.idioma,
        category: MODELO_AVISO.categoria,
        components: [
          {
            type: 'BODY',
            text: MODELO_AVISO.texto,
            example: { body_text: [[...MODELO_AVISO.exemplo]] },
          },
        ],
      },
    );
    if (status < 300) return { ok: true };
    const falha = (
      json as { error?: { error_subcode?: number; message?: string } }
    )?.error;
    // 2388024: já existe um modelo com este nome neste idioma.
    if (
      falha?.error_subcode === 2388024 ||
      /already exists/i.test(String(falha?.message ?? ''))
    ) {
      return { ok: true };
    }
    return { ok: false, ...erroDaMeta(status, json) };
  } catch (error) {
    return {
      ok: false,
      codigo: 'sem_resposta',
      erro: `A Meta não respondeu (${(error as Error).message}).`,
    };
  }
}

/** Tira da lista o que passou do prazo de guarda. */
export function semVencidos(
  pendentes: Record<string, AvisoPendente>,
  agora: number,
): Record<string, AvisoPendente> {
  const limite = agora - GUARDA_HORAS * 60 * 60 * 1000;
  return Object.fromEntries(
    Object.entries(pendentes).filter(
      ([, item]) => Date.parse(item.desde) >= limite,
    ),
  );
}
