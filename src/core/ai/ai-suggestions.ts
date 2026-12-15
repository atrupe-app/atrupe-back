import { AiPlanFeatures } from './ai-plan';
import { AiToolExecutionResult } from './ai.types';

/**
 * O próximo passo depois de cada resposta (15/12/2026): botões com a próxima
 * pergunta, escolhidos pelo que o assistente acabou de consultar. A regra é
 * fixa e não chama o modelo. Cada sugestão é uma mensagem pronta: a pessoa
 * clica e ela vai ao chat como se tivesse sido digitada. As que pedem uma
 * proposta continuam no fluxo de sempre (a IA propõe, a pessoa aplica).
 */
export interface AiSuggestion {
  /** O texto do botão e da mensagem. */
  message: string;
  /** A ferramenta que a sugestão aciona: some se ela acabou de rodar. */
  tool?: string;
  /** O recurso do plano sem o qual a sugestão não aparece. */
  feature?: string;
}

const MAX_SUGGESTIONS = 3;

/** Depois de cada ferramenta (com sucesso), o que costuma vir em seguida. */
const NEXT_STEPS: Record<string, AiSuggestion[]> = {
  get_follow_up_today: [
    {
      message:
        'Marque o próximo contato dos orçamentos atrasados para amanhã às 9h',
      tool: 'propose_next_contact',
      feature: 'sales_follow_up',
    },
    {
      message: 'Por que perdemos orçamentos este mês?',
      tool: 'get_lost_reasons_summary',
      feature: 'quotation_rejection_reasons',
    },
  ],
  get_lost_reasons_summary: [
    {
      message: 'Quem devo retomar hoje?',
      tool: 'get_follow_up_today',
      feature: 'sales_follow_up',
    },
    {
      message: 'Quais produtos mais venderam este mês?',
      tool: 'get_sales_top_products',
    },
  ],
  get_sales_summary: [
    {
      message: 'Quais clientes mais compraram este mês?',
      tool: 'get_sales_top_clients',
    },
    {
      message: 'Quais produtos mais venderam este mês?',
      tool: 'get_sales_top_products',
    },
    {
      message: 'Compare com o mesmo período do mês passado',
      tool: 'get_sales_summary',
    },
  ],
  get_sales_top_clients: [
    {
      message: 'Quais produtos mais venderam este mês?',
      tool: 'get_sales_top_products',
    },
  ],
  get_sales_top_products: [
    {
      message: 'Quais clientes mais compraram este mês?',
      tool: 'get_sales_top_clients',
    },
  ],
  get_financial_summary: [
    {
      message: 'Quais recebimentos estão atrasados?',
      tool: 'search_operational_records',
      feature: 'accounts_receivable',
    },
    {
      message: 'O que vence nos próximos 7 dias no a pagar?',
      tool: 'search_operational_records',
      feature: 'accounts_payable',
    },
  ],
  get_cash_flow_summary: [
    {
      message: 'O que vence nos próximos 7 dias no a pagar?',
      tool: 'search_operational_records',
      feature: 'accounts_payable',
    },
    {
      message: 'Quais recebimentos estão atrasados?',
      tool: 'search_operational_records',
      feature: 'accounts_receivable',
    },
  ],
  get_cash_status: [
    {
      message: 'Quais vendas estão esperando na frente de caixa?',
      tool: 'get_cash_front_queue',
      feature: 'pdv_screen',
    },
  ],
  check_fiscal_setup: [
    {
      message: 'Por que minha última nota foi recusada?',
      tool: 'get_recent_invoice_rejections',
      feature: 'nota_fiscal',
    },
  ],
  get_recent_invoice_rejections: [
    {
      message: 'Confira a configuração fiscal da empresa',
      tool: 'check_fiscal_setup',
      feature: 'nota_fiscal',
    },
  ],
  list_registration_issues: [
    {
      message: 'Quais produtos estão sem NCM ou sem código de serviço?',
      tool: 'check_fiscal_setup',
      feature: 'nota_fiscal',
    },
  ],
  get_fiscal_setup_context: [
    {
      message: 'Confira a configuração fiscal da empresa',
      tool: 'check_fiscal_setup',
      feature: 'nota_fiscal',
    },
  ],
};

/**
 * Até três sugestões, na ordem das ferramentas que rodaram. Some a sugestão
 * cuja ferramenta já respondeu nesta mensagem (exceto a comparação, que é a
 * mesma ferramenta com outro período) e a que o plano não tem.
 */
export function nextStepSuggestions(
  executed: Pick<AiToolExecutionResult, 'name' | 'status'>[],
  features: AiPlanFeatures,
): string[] {
  const ran = new Set(
    executed.filter((tool) => tool.status === 'success').map((t) => t.name),
  );
  const picked: string[] = [];
  for (const name of ran) {
    for (const suggestion of NEXT_STEPS[name] ?? []) {
      if (suggestion.feature && !features.has(suggestion.feature)) continue;
      if (
        suggestion.tool &&
        suggestion.tool !== name &&
        ran.has(suggestion.tool)
      ) {
        continue;
      }
      if (picked.includes(suggestion.message)) continue;
      picked.push(suggestion.message);
      if (picked.length === MAX_SUGGESTIONS) return picked;
    }
  }
  return picked;
}
