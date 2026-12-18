/**
 * Confere os dados do cadastro fiscal antes de mandá-los ao provedor, e
 * traduz a recusa dele para o nome do campo que o cliente vê no formulário.
 *
 * Motivo: o provedor recusa o cadastro com uma mensagem técnica
 * ("O Valor {31210440} do campo [CadastroEmpresa/MunCodigo] é inválido"), que
 * o onboarding trocava por "a configuração será concluída pela equipe Atrupe".
 * O cliente ficava num banner girando sem saber que bastava corrigir um campo.
 */

/** Os dois primeiros dígitos do código IBGE do município são os da UF. */
export const UF_PREFIXO_IBGE: Record<string, string> = {
  RO: '11',
  AC: '12',
  AM: '13',
  RR: '14',
  PA: '15',
  AP: '16',
  TO: '17',
  MA: '21',
  PI: '22',
  CE: '23',
  RN: '24',
  PB: '25',
  PE: '26',
  AL: '27',
  SE: '28',
  BA: '29',
  MG: '31',
  ES: '32',
  RJ: '33',
  SP: '35',
  PR: '41',
  SC: '42',
  RS: '43',
  MS: '50',
  MT: '51',
  GO: '52',
  DF: '53',
};

export interface DadosDoCadastroFiscal {
  cnpj?: string | null;
  uf?: string | null;
  codigoIbge?: string | null;
  cep?: string | null;
}

const digitos = (valor?: string | null) => (valor || '').replace(/\D/g, '');

/**
 * Devolve a lista de problemas que o cliente consegue corrigir sozinho, em
 * ordem de leitura do formulário. Lista vazia significa que os dados podem ir
 * ao provedor.
 */
export function conferirDadosDoCadastro(
  dados: DadosDoCadastroFiscal,
): string[] {
  const problemas: string[] = [];

  const cnpj = digitos(dados.cnpj);
  if (cnpj.length !== 14) {
    problemas.push('CNPJ: informe os 14 dígitos.');
  }

  const uf = (dados.uf || '').trim().toUpperCase();
  const prefixoDaUf = UF_PREFIXO_IBGE[uf];
  if (!prefixoDaUf) {
    problemas.push('UF: informe a sigla do estado com 2 letras.');
  }

  const cep = digitos(dados.cep);
  if (cep && cep.length !== 8) {
    problemas.push('CEP: informe os 8 dígitos.');
  }

  const ibge = digitos(dados.codigoIbge);
  if (!ibge) {
    problemas.push(
      'Cód. IBGE: informe o código IBGE do município, com 7 dígitos. Ele é preenchido sozinho quando o CEP é digitado.',
    );
  } else if (cep && ibge === cep) {
    problemas.push(
      `Cód. IBGE: o valor informado (${ibge}) é o CEP, não o código IBGE do município. O código IBGE tem 7 dígitos e é preenchido sozinho quando o CEP é digitado.`,
    );
  } else if (ibge.length !== 7) {
    problemas.push(
      `Cód. IBGE: o código IBGE do município tem 7 dígitos, e o valor informado (${ibge}) tem ${ibge.length}.`,
    );
  } else if (prefixoDaUf && !ibge.startsWith(prefixoDaUf)) {
    problemas.push(
      `Cód. IBGE: o código ${ibge} não pertence a ${uf}, cujos municípios começam com ${prefixoDaUf}.`,
    );
  }

  return problemas;
}

/** Campos do cadastro no provedor, com o nome que eles têm no formulário. */
const CAMPOS_DO_PROVEDOR: Record<string, string> = {
  MunCodigo: 'Cód. IBGE',
  EmpCNPJ: 'CNPJ',
  EmpRazSocial: 'Razão Social',
  EmpNomFantasia: 'Nome Fantasia',
  EmpApelido: 'Nome Fantasia',
  EmpIE: 'Inscrição Estadual',
  EmpIM: 'Inscrição Municipal',
  EmpCEP: 'CEP',
  EmpEndereco: 'Logradouro',
  EmpNumero: 'Número',
  EmpBairro: 'Bairro',
  EmpComplemento: 'Complemento',
  ArquivoPFX: 'Certificado digital',
  Senha: 'Senha do certificado',
  TipoCertificado: 'Tipo do certificado',
};

/**
 * Traduz a recusa do provedor. Devolve null quando a mensagem não é uma recusa
 * de dado (queda de rede, token, indisponibilidade): nesses casos não há o que
 * o cliente corrija, e a configuração segue para a equipe.
 */
export function traduzirRecusaDoProvedor(mensagem: string): string | null {
  if (!mensagem || !mensagem.includes('rejeitou o cadastro')) return null;

  const campoBruto = /\[(?:[^\]/]*\/)*([^\]/]+)\]/.exec(mensagem)?.[1];
  const campo = campoBruto ? CAMPOS_DO_PROVEDOR[campoBruto] : undefined;
  const valor = /O Valor\s*\{\s*([^}]*?)\s*\}/.exec(mensagem)?.[1];

  if (campo) {
    const comValor = valor ? ` (valor enviado: ${valor})` : '';
    return `O emissor de notas recusou o cadastro no campo ${campo}${comValor}. Corrija esse campo e envie de novo.`;
  }

  // Recusa de dado sem campo reconhecido: a mensagem do provedor ainda diz
  // mais ao cliente do que "aguarde", então vai inteira.
  return `O emissor de notas recusou o cadastro. ${mensagem.replace(/^.*rejeitou o cadastro\.\s*/, '')}`.trim();
}
