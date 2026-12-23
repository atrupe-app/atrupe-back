/**
 * Regras dos recursos de plano que pertencem ao CÓDIGO.
 *
 * A composição de cada plano (quais recursos ele inclui) é dado: fica em
 * `plan_features` e é o superadmin quem decide, no painel de planos. O que
 * cada chave libera, de quais outras ela depende e onde ela é aplicada
 * continua aqui, porque só um deploy muda isso.
 */

/** Todas as chaves de recurso de plano que o código conhece. */
export const PLAN_FEATURE_KEYS = [
  'pdf_show_item_details',
  'sectors_configuration',
  'service_order_current_phase',
  'quotation_quick_sale',
  'quotation_rejection_reasons',
  'service_order_cancellation_reason',
  'quotation_status_configuration',
  'quotation_status_column',
  'delivery_production_tabs',
  'delivery_production_stages',
  'delivery_stage_status_change',
  'accounts_receivable',
  'accounts_payable',
  'cash_control',
  'bank_account_cash_control_switch',
  'pdv_screen',
  'bank_account_creation',
  'payment_condition_operator_fee',
  'credit_limit_configuration',
  'product_composition',
  'product_production_stages',
  'client_additional_tabs',
  'supplier_additional_tabs',
  'client_responsible_management',
  'bank_account_delete',
  'bank_account_provision',
  'payment_difference',
  // 10/10/2026: as do LITE que faltavam, as de PRO, ELITE e FULL e a de
  // faturar na entrega (fora de todo plano até o PO decidir).
  'multiple_companies',
  'transaction_cancel_reasons',
  'can_bill_on_delivery_and_checkout',
  'cost_base',
  'pricing_center',
  'production_manager',
  'productivity_tracking',
  'stock_control',
  'invoice_entry',
  // 22/11/2026: compras e lotes no FULL (ES-8 a ES-17)
  'purchasing',
  // 14/10/2026: o bloqueio da venda pelo limite de crédito (LITE).
  'credit_limit_enforcement',
  // 13/10/2026: Papéis no LITE (gráfica rápida). O papel é um material com a
  // forma "folha", sem custo nem preço; a contagem de folhas sai no item.
  'paper_register',
  // 24/10/2026: o terceirizado avulso já no START (T-5): a linha avulsa
  // dentro do item e o serviço terceirizado como item, sem a composição.
  'outsourced_item',
  // 28/10/2026: o assistente de IA por plano, do START em diante (agente do
  // START e do LITE). O interruptor global (system_settings) continua como
  // emergência: desligado, ninguém usa; ligado, vale o plano.
  'ai_assistant',
  // 29/10/2026: o acompanhamento comercial (CRM, área 13) é do LITE; até
  // aqui chegava ao START sem chave (CRM-7).
  'sales_follow_up',
  // 29/10/2026: a tela por setor da produção no PRO, sem controle de tempo
  // (GP-46, GP-47); o ELITE liga o tempo por production_manager.
  'sector_board',
  // 28/11/2026: a locação do LITE em diante (área 14): os períodos como
  // variações, a reserva do bem único e o contrato. No
  // START a locação é um produto comum, sem a chave.
  'rental',
] as const;

export type PlanFeatureKey = (typeof PLAN_FEATURE_KEYS)[number];

export const isPlanFeatureKey = (key: string): key is PlanFeatureKey =>
  (PLAN_FEATURE_KEYS as readonly string[]).includes(key);

/**
 * Dependências: a chave só funciona com as que ela exige. O painel não deixa
 * ligar uma chave sem as que ela exige, nem desligar uma exigida enquanto
 * houver dependente ligado — a não ser com a cascata explícita.
 */
export const FEATURE_DEPENDENCIES: Partial<
  Record<PlanFeatureKey, PlanFeatureKey[]>
> = {
  // As etapas e a mudança de status aparecem dentro das abas de produção.
  delivery_production_stages: ['delivery_production_tabs'],
  delivery_stage_status_change: ['delivery_production_tabs'],
  // As etapas de produção são setores marcados como etapa.
  product_production_stages: ['sectors_configuration'],
  // O switch só tem efeito com o controle de caixa.
  bank_account_cash_control_switch: ['cash_control'],
  // Os motivos usados ao rejeitar e cancelar vêm do mesmo cadastro.
  service_order_cancellation_reason: ['quotation_rejection_reasons'],
  // A coluna mostra os status personalizados.
  quotation_status_column: ['quotation_status_configuration'],
  // A base de custos e o gerenciador partem da composição do produto.
  cost_base: ['product_composition'],
  production_manager: ['product_composition'],
  // A tela por setor parte das etapas da composição, como o gerenciador.
  sector_board: ['product_composition'],
  // A precificação e o estoque leem os custos prontos.
  pricing_center: ['cost_base'],
  stock_control: ['cost_base'],
  // A produtividade mede o que o gerenciador registra.
  productivity_tracking: ['production_manager'],
  // A entrada de nota alimenta o estoque.
  invoice_entry: ['stock_control'],
  // As compras dão entrada no estoque
  purchasing: ['stock_control'],
  // O bloqueio confere o limite que a configuração cadastra.
  credit_limit_enforcement: ['credit_limit_configuration'],
};

/** Quem depende de `key` (inverso de FEATURE_DEPENDENCIES). */
export function dependentsOf(key: string): PlanFeatureKey[] {
  return (Object.keys(FEATURE_DEPENDENCIES) as PlanFeatureKey[]).filter((k) =>
    FEATURE_DEPENDENCIES[k]?.includes(key as PlanFeatureKey),
  );
}

/**
 * Onde o recurso é aplicado quando o plano não o inclui:
 * - `api`: o servidor recusa (403) — e a tela também esconde;
 * - `tela`: só a interface esconde (é exibição, ou não há API a proteger);
 * - `nenhum`: a chave ainda não muda nada no sistema.
 */
export type FeatureEnforcementLevel = 'api' | 'tela' | 'nenhum';

export const FEATURE_ENFORCEMENT: Record<
  PlanFeatureKey,
  { level: FeatureEnforcementLevel; detail: string }
> = {
  pdf_show_item_details: {
    level: 'tela',
    detail:
      'O PDF é montado na tela; a API entrega os dados do orçamento de qualquer forma.',
  },
  sectors_configuration: {
    level: 'api',
    detail: 'Criar, editar e excluir setores.',
  },
  service_order_current_phase: {
    level: 'tela',
    detail: 'Coluna "Fase atual" na lista de ordens de serviço.',
  },
  quotation_quick_sale: {
    level: 'api',
    detail:
      'Venda rápida (orçamento sem cliente obrigatório): botão em Orçamentos e no menu Vendas.',
  },
  quotation_rejection_reasons: {
    level: 'api',
    detail: 'Cadastro de motivos e motivo ao rejeitar orçamento.',
  },
  service_order_cancellation_reason: {
    level: 'api',
    detail: 'Motivo ao cancelar ordem de serviço.',
  },
  quotation_status_configuration: {
    level: 'api',
    detail: 'Criar, editar e excluir status de orçamento.',
  },
  quotation_status_column: {
    level: 'tela',
    detail: 'Coluna "Status" na lista de orçamentos.',
  },
  delivery_production_tabs: {
    level: 'api',
    detail: 'Abas "Produção" e "Todos" da agenda de entrega.',
  },
  delivery_production_stages: {
    level: 'tela',
    detail: 'Etapas exibidas na lista da agenda de entrega.',
  },
  delivery_stage_status_change: {
    level: 'api',
    detail: 'Alterar o status das etapas de produção.',
  },
  accounts_receivable: {
    level: 'api',
    detail: 'Tela de contas a receber (a lista).',
  },
  accounts_payable: {
    level: 'api',
    detail: 'Tela de contas a pagar (a lista).',
  },
  cash_control: {
    level: 'api',
    detail: 'Controle de caixa inteiro (abrir, fechar, transferir, listar).',
  },
  bank_account_cash_control_switch: {
    level: 'api',
    detail:
      'Ligar ou desligar o controle de caixa de uma conta bancária (sem o recurso, a API ignora a mudança).',
  },
  pdv_screen: {
    level: 'api',
    detail:
      'Frente de caixa inteira: sessão do operador, fila das vendas e enviar a venda rápida ao caixa (Fase 7.4).',
  },
  bank_account_creation: {
    level: 'api',
    detail: 'Criar contas bancárias.',
  },
  payment_condition_operator_fee: {
    level: 'api',
    detail: 'Informar ou alterar a taxa da operadora e o repasse.',
  },
  credit_limit_configuration: {
    level: 'api',
    detail: 'Limite de crédito padrão e limite por cliente.',
  },
  product_composition: {
    level: 'api',
    detail:
      'Incluir composição em produto (produto já composto segue editável).',
  },
  product_production_stages: {
    level: 'api',
    detail: 'Incluir etapas no produto e marcar setor como etapa de produção.',
  },
  client_additional_tabs: {
    level: 'api',
    detail:
      'Orçamentos, ordens de serviço e financeiro filtrados pelo cliente.',
  },
  supplier_additional_tabs: {
    level: 'api',
    detail: 'Financeiro filtrado pelo fornecedor.',
  },
  client_responsible_management: {
    level: 'api',
    detail: 'Atribuir responsável ao cliente e filtrar a carteira.',
  },
  bank_account_delete: {
    level: 'api',
    detail: 'Excluir contas bancárias.',
  },
  bank_account_provision: {
    level: 'api',
    detail: 'Usar o tipo "provisionar" nas contas bancárias.',
  },
  payment_difference: {
    level: 'api',
    detail: 'Registrar a diferença no recebimento ou pagamento.',
  },
  multiple_companies: {
    level: 'api',
    detail: 'Criar outra empresa (POST /company).',
  },
  transaction_cancel_reasons: {
    level: 'api',
    detail:
      'Motivo e observação no cancelamento de contas a pagar e a receber.',
  },
  can_bill_on_delivery_and_checkout: {
    level: 'api',
    detail:
      'Faturar na entrega, "o vendedor define na venda" e "Cobrar na venda" nas séries (Lite em diante, 01/12/2026; de 14/10 a 01/12 o faturar na entrega foi do Start; o "Cobrar na venda" desde 02/12). Sem ela, a série não aceita essas opções e o orçamento nasce "Faturar no pedido" (series-billing.ts). Faturar na frente de caixa continua pedindo a frente de caixa.',
  },
  cost_base: {
    level: 'api',
    detail:
      'Patrimônios (/asset) e materiais (/material; sem ela, só o papel do LITE, com paper_register) já exigem; processos, composição e base de custos exigem quando a API de cada módulo nascer.',
  },
  pricing_center: {
    level: 'tela',
    detail:
      'Telas em implantação; o servidor passa a exigir quando a API da precificação nascer (módulo 4).',
  },
  production_manager: {
    level: 'tela',
    detail:
      'Telas em implantação; o servidor passa a exigir quando a API do gerenciador de produção nascer (módulo 3).',
  },
  productivity_tracking: {
    level: 'tela',
    detail:
      'Telas em implantação; o servidor passa a exigir quando a API da produtividade nascer (módulo 3).',
  },
  stock_control: {
    level: 'api',
    detail: 'Saldo e movimentos do estoque, com o custo médio (Fase 7.5).',
  },
  invoice_entry: {
    level: 'api',
    detail:
      'Entrada de nota pelo XML da NF-e, conciliação com o de-para do fornecedor e entrada no estoque (Fase 7.5).',
  },
  purchasing: {
    level: 'api',
    detail:
      'Solicitação de material, cotação, pedido de compra (entrega, conferência com a nota, contas a pagar e entrada no estoque) e o estoque por lote (ES-8 a ES-17).',
  },
  credit_limit_enforcement: {
    level: 'api',
    detail:
      'Aprovação do orçamento recusada com cliente bloqueado, condição fora das permitidas ou saldo acima do limite.',
  },
  paper_register: {
    level: 'api',
    detail:
      'Cadastros › Papéis sem a base de custos: GET /material?paper=true lista só os papéis, sem custo nem preço, e POST e PATCH /material aceitam só os campos do papel. Com a base de custos, vale a tela completa de Materiais.',
  },
  outsourced_item: {
    level: 'api',
    detail:
      'Terceirizado avulso: a linha avulsa (LOOSE) dentro do item (POST :id/item/:itemId/line e a prévia), o serviço terceirizado como item (POST :id/add-outsourced e a prévia) e o acréscimo sobre o custo (PUT /sale/settings). A composição (product_composition) também libera os três. O produto do catálogo dentro do item (linha PART) não pede recurso: vale em todos os planos desde 21/12/2026.',
  },
  ai_assistant: {
    level: 'api',
    detail:
      'Assistente de IA (/ai): o chat, as conversas e as propostas. Cada ferramenta confere também o recurso da consulta (contas a receber, a pagar, nota fiscal…). A cota do mês é o limite ai_messages_month.',
  },
  sector_board: {
    level: 'api',
    detail:
      'A tela por setor da produção sem controle de tempo (PRO, GP-46): projetos e tarefas nascem da venda aprovada, cada setor vê a sua fila e conclui o que é seu; a configuração dos gerenciadores e tipos de tarefa. Agenda com hora, relógio, pessoas na tarefa e produtividade continuam pedindo production_manager.',
  },
  rental: {
    level: 'api',
    detail:
      'Locação (área 14): o tipo Locação do produto com os dias do período, o bem único e os dados do ponto (/product/:id/rental-settings), as datas e a reserva no item do orçamento e o contrato. Só aparece para a empresa que ligou a locação em O que a empresa faz.',
  },
  sales_follow_up: {
    level: 'api',
    detail:
      'Acompanhamento comercial (CRM, área 13): resumo e configuração do acompanhamento, registrar contato e a linha do tempo, contatos do cliente, modelos de mensagem, e-mail diário, os focos e a ordenação por próximo contato na lista de orçamentos, clientes sem compra no relatório e as ferramentas da IA do acompanhamento.',
  },
};

/** Rótulos das categorias do catálogo (`Feature.category` é texto livre). */
export const FEATURE_CATEGORY_LABELS: Record<string, string> = {
  configuration: 'Empresa e sistema',
  clients: 'Clientes',
  suppliers: 'Fornecedores',
  quotations: 'Orçamentos',
  service_orders: 'Ordens de serviço',
  pdf: 'Impressão',
  delivery: 'Produção e entrega',
  products: 'Produtos',
  costs: 'Custos e preços',
  production: 'Gerenciador de produção',
  stock: 'Estoque',
  financial: 'Financeiro',
};

/** Ordem das categorias na matriz do painel. */
export const FEATURE_CATEGORY_ORDER = [
  'configuration',
  'clients',
  'suppliers',
  'quotations',
  'service_orders',
  'pdf',
  'delivery',
  'products',
  'costs',
  'production',
  'stock',
  'financial',
];

/**
 * Regra cumulativa (10/10/2026): nos planos globais, fora o Trial, as chaves
 * ativas de um plano estão contidas nas do plano seguinte, pela `order`
 * (START < LITE < PRO < ELITE < FULL). O Trial é coluna livre da matriz.
 */
export const isCumulativePlanType = (planType: string) => planType !== 'TRIAL';

export interface CumulativeViolation<P> {
  /** O plano de baixo, que tem as chaves. */
  lowerPlan: P;
  /** O plano logo acima, que não as tem. */
  higherPlan: P;
  keys: string[];
}

/**
 * Confere a regra na matriz: cada par de planos vizinhos em que o de cima não
 * tem o que o de baixo tem. Vazio = matriz cumulativa.
 */
export function cumulativeViolations<
  P extends { planType: string; order: number },
>(plans: { plan: P; keys: Iterable<string> }[]): CumulativeViolation<P>[] {
  const chain = plans
    .filter((p) => isCumulativePlanType(p.plan.planType))
    .map((p) => ({ plan: p.plan, keys: new Set(p.keys) }))
    .sort((a, b) => a.plan.order - b.plan.order);
  const violations: CumulativeViolation<P>[] = [];
  for (let i = 1; i < chain.length; i++) {
    const lower = chain[i - 1];
    const higher = chain[i];
    const keys = [...lower.keys].filter((k) => !higher.keys.has(k)).sort();
    if (keys.length) {
      violations.push({ lowerPlan: lower.plan, higherPlan: higher.plan, keys });
    }
  }
  return violations;
}

/**
 * Assinaturas "atuais" de um plano, para contar quem é atingido por uma
 * mudança e quem mantém um recurso retirado do plano: ativas ou bloqueadas
 * (o bloqueio é temporário). Reservas de contratação (`temp_`) ficam fora.
 */
export const CURRENT_SUBSCRIPTION_STATUSES = ['ACTIVE', 'BLOCKED'] as const;

/** Origem de um recurso concedido a uma assinatura fora do plano. */
export const GRANT_SOURCE = {
  PLAN_RETAINED: 'PLAN_RETAINED',
  COURTESY: 'COURTESY',
} as const;
