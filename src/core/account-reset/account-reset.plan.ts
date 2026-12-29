/**
 * O que "zerar dados da conta" apaga, em que ordem, e o que fica.
 *
 * A ordem respeita as chaves estrangeiras: filho antes do pai. Duas chaves
 * ficam de fora de propósito porque o banco as anula sozinho (ON DELETE SET
 * NULL): o vínculo da conta bancária com o caixa e o da nota fiscal com o
 * orçamento e a O.S. — por isso nota fiscal pode ficar quando o resto sai.
 *
 * O teste do plano cruza esta lista com o schema: um modelo novo com
 * `companyId` que não esteja aqui nem em `KEPT_MODELS` faz o teste falhar, e
 * uma referência obrigatória (ou opcional com Restrict) a um modelo apagado
 * também.
 */

export type ResetGroup =
  | 'fiscal'
  | 'documents'
  | 'financial'
  | 'stock'
  | 'registries'
  | 'payroll'
  | 'settings';

export interface ResetStep {
  /** Nome do modelo no schema (PascalCase). */
  model: string;
  /** Como aparece na prévia; vazio para as tabelas filhas, contadas junto. */
  label?: string;
  group: ResetGroup;
  where: (companyId: string) => Record<string, any>;
  /**
   * Fica com a opção de manter clientes e produtos: o cliente com contatos,
   * endereços e condições, e o produto com tudo de que o preço dele depende.
   */
  keptWithRegistries?: true;
  /** Fica com a opção de manter também os fornecedores. */
  keptWithSuppliers?: true;
}

export interface ResetOptions {
  /** Apaga as notas fiscais (que, se ficarem, só perdem o vínculo). */
  includeFiscalDocuments: boolean;
  /**
   * Apaga as configurações e recria o padrão de conta nova (séries,
   * condições, categorias, conta bancária e os exemplos do cadastro).
   */
  restoreDefaults: boolean;
  /**
   * Mantém os clientes e os produtos (com materiais, processos e patrimônio,
   * que a composição do produto usa). Não combina com `restoreDefaults`: as
   * categorias e as condições de pagamento deles são configurações.
   */
  keepClientsAndProducts: boolean;
  /**
   * Mantém também os fornecedores, com contatos, endereços e condições. Só
   * com `keepClientsAndProducts`: o vínculo do item da nota do fornecedor é
   * com o material, e o contato pode ser dos dois.
   */
  keepSuppliers: boolean;
  /**
   * O próximo orçamento volta a ser o nº 1, em todas as séries. A O.S. usa o
   * número do orçamento; a numeração das notas não muda.
   */
  restartNumbering: boolean;
}

export const GROUP_LABELS: Record<ResetGroup, string> = {
  fiscal: 'Notas fiscais',
  documents: 'Orçamentos e ordens de serviço',
  financial: 'Financeiro',
  stock: 'Estoque',
  registries: 'Cadastros',
  payroll: 'Folha de pagamento',
  settings: 'Configurações',
};

const byQuotation = (companyId: string) => ({ quotation: { companyId } });
const byOrder = (companyId: string) => ({
  order: { quotation: { companyId } },
});

/** Os passos, na ordem em que rodam. */
export const RESET_STEPS: ResetStep[] = [
  // Notas fiscais (só com a opção).
  {
    model: 'NfeCorrectionDocument',
    group: 'fiscal',
    where: (companyId) => ({ correctionEvent: { nfe: { companyId } } }),
  },
  {
    model: 'NfeCorrectionEvent',
    group: 'fiscal',
    where: (companyId) => ({ nfe: { companyId } }),
  },
  {
    model: 'NfeDanfeDocument',
    group: 'fiscal',
    where: (companyId) => ({ nfe: { companyId } }),
  },
  {
    model: 'NfeOrder',
    group: 'fiscal',
    where: (companyId) => ({ nfe: { companyId } }),
  },
  {
    model: 'Nfe',
    label: 'NF-e',
    group: 'fiscal',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Nfse',
    label: 'NFS-e',
    group: 'fiscal',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Nfce',
    label: 'NFC-e',
    group: 'fiscal',
    where: (companyId) => ({ companyId }),
  },
  {
    // Nota avulsa que ficou pela metade. Vai junto com as notas: é trabalho
    // da conta, e manter rascunho de uma empresa que foi zerada só faria
    // reaparecer destinatário e itens antigos na próxima emissão.
    model: 'FiscalStandaloneDraft',
    label: 'Rascunhos de nota avulsa',
    group: 'fiscal',
    where: (companyId) => ({ companyId }),
  },

  // Produção, entrega, O.S. e orçamentos.
  {
    model: 'ProductionTimeEntry',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    // Os pedidos de refazer a O.S. (GP-51)
    model: 'OrderRedo',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    // As saídas dos veículos (fase 1): as paradas saem com a saída
    model: 'ProductionTrip',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionVehicleRequest',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    // Os blocos de agenda da tarefa (GP-52)
    model: 'ProductionTaskSlot',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionTask',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionProject',
    label: 'Projetos de produção',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PendingSale',
    label: 'Vendas na fila do caixa',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  // As etapas por item da agenda (§4.7) saem antes das do pedido
  {
    model: 'ProductionItemStage',
    group: 'documents',
    where: (companyId) => ({ schedule: { companyId } }),
  },
  {
    model: 'ProductionStage',
    group: 'documents',
    where: (companyId) => ({ schedule: { companyId } }),
  },
  {
    model: 'DeliverySchedule',
    label: 'Agendamentos de entrega',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  { model: 'OrderHistory', group: 'documents', where: byOrder },
  // O vínculo entre nota e O.S. sai com a O.S.; a nota, se ficar, segue.
  { model: 'NfeOrder', group: 'documents', where: byOrder },
  // Os arquivos da O.S. (GP-49) saem com ela
  {
    model: 'OrderFile',
    label: 'Arquivos das O.S.',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Order',
    label: 'Ordens de serviço',
    group: 'documents',
    where: byQuotation,
  },
  { model: 'DeliveryInfo', group: 'documents', where: byQuotation },
  { model: 'QuotationHistory', group: 'documents', where: byQuotation },
  // Os contatos da negociação (CRM fase 2) saem com o orçamento
  {
    model: 'QuotationContact',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'QuotationInstallment',
    group: 'documents',
    where: (companyId) => ({ quotationPayment: { quotation: { companyId } } }),
  },
  { model: 'QuotationPayment', group: 'documents', where: byQuotation },
  {
    model: 'QuotationProductItem',
    group: 'documents',
    where: (companyId) => ({ quotationProduct: { quotation: { companyId } } }),
  },
  { model: 'QuotationProduct', group: 'documents', where: byQuotation },
  // O rascunho do item montado na hora leva junto a composição dele.
  {
    model: 'QuotationDraft',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Quotation',
    label: 'Orçamentos',
    group: 'documents',
    where: (companyId) => ({ companyId }),
  },

  // Financeiro.
  {
    model: 'ReceivableHistory',
    group: 'financial',
    where: (companyId) => ({ receivable: { companyId } }),
  },
  {
    model: 'ReceivableInstallment',
    group: 'financial',
    where: (companyId) => ({ receivable: { companyId } }),
  },
  {
    model: 'Receivable',
    label: 'Contas a receber',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PayableHistory',
    group: 'financial',
    where: (companyId) => ({ payable: { companyId } }),
  },
  {
    model: 'PayableInstallment',
    group: 'financial',
    where: (companyId) => ({ payable: { companyId } }),
  },
  {
    model: 'Commission',
    label: 'Comissões',
    group: 'financial',
    where: (companyId) => ({
      OR: [{ supplier: { companyId } }, { payable: { companyId } }],
    }),
  },
  {
    model: 'Payable',
    label: 'Contas a pagar',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'BankStatementLine',
    label: 'Extratos importados',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  // O resumo das faturas do cartão de crédito sai com as linhas delas (CX-7),
  // antes da conta do cartão, que ele prende
  {
    model: 'CreditCardInvoice',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  // Os arquivos do financeiro saem com os lançamentos (ARQ-1)
  {
    model: 'FinancialFile',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  // O que a conciliação aprendeu sai com os extratos (AC-2)
  {
    model: 'ConciliationMemory',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  // As respostas do administrador às ações a conferir (28/12/2026): o aviso
  // sai do histórico dos títulos, que saem aqui
  {
    model: 'SuspiciousActionReview',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  // A baixa em conta sem controle de caixa entra direto na conta, sem caixa.
  {
    model: 'Transaction',
    label: 'Movimentações de caixa',
    group: 'financial',
    where: (companyId) => ({
      OR: [{ cashRegister: { companyId } }, { bankAccount: { companyId } }],
    }),
  },
  {
    model: 'CashSession',
    label: 'Sessões da frente de caixa',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'CashRegister',
    label: 'Caixas',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ScheduledExpense',
    label: 'Despesas programadas',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'FinancialFlow',
    label: 'Lançamentos de fluxo',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Invoice',
    label: 'Faturas',
    group: 'financial',
    where: (companyId) => ({ companyId }),
  },

  // Estoque: as compras e os lotes (ES-8 a ES-17), os saldos, os
  // movimentos e as entradas de nota. O lote aponta para o saldo: sai antes.
  {
    model: 'StockLotEvent',
    group: 'stock',
    where: (companyId) => ({ lot: { companyId } }),
  },
  {
    model: 'StockLot',
    label: 'Lotes',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PurchaseEvent',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PurchaseQuote',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PurchaseOrderItem',
    group: 'stock',
    where: (companyId) => ({ order: { companyId } }),
  },
  {
    model: 'PurchaseOrder',
    label: 'Pedidos de compra',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PurchaseRequest',
    label: 'Solicitações de material',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'StockMovement',
    label: 'Movimentos de estoque',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'StockItem',
    label: 'Saldos de estoque',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'InboundInvoice',
    label: 'Entradas de nota',
    group: 'stock',
    where: (companyId) => ({ companyId }),
  },

  // Cadastros: clientes, fornecedores, produtos e patrimônio. O contato e o
  // endereço têm um passo para o cliente e outro para o fornecedor, porque o
  // cliente pode ficar; o que é dos dois vai (ou fica) com o cliente.
  {
    model: 'ClientPaymentCondition',
    group: 'registries',
    where: (companyId) => ({ client: { companyId } }),
    keptWithRegistries: true,
  },
  {
    model: 'SupplierPaymentCondition',
    group: 'registries',
    where: (companyId) => ({ supplier: { companyId } }),
    keptWithSuppliers: true,
  },
  {
    model: 'Contact',
    group: 'registries',
    where: (companyId) => ({ client: { companyId } }),
    keptWithRegistries: true,
  },
  {
    model: 'Contact',
    group: 'registries',
    where: (companyId) => ({ supplier: { companyId }, clientId: null }),
    keptWithSuppliers: true,
  },
  // Só os endereços de clientes e fornecedores; o da empresa e os dos
  // colaboradores ficam.
  {
    model: 'Address',
    group: 'registries',
    where: (companyId) => ({ client: { companyId } }),
    keptWithRegistries: true,
  },
  {
    // `ownerId` é a chave do cliente no endereço
    model: 'Address',
    group: 'registries',
    where: (companyId) => ({ supplier: { companyId }, ownerId: null }),
    keptWithSuppliers: true,
  },
  {
    model: 'Client',
    label: 'Clientes',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  // O vínculo do item da nota do fornecedor com o material.
  {
    model: 'SupplierItemLink',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithSuppliers: true,
  },
  {
    model: 'Supplier',
    label: 'Fornecedores',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithSuppliers: true,
  },
  {
    model: 'ProductFiscalData',
    group: 'registries',
    where: (companyId) => ({ product: { companyId } }),
    keptWithRegistries: true,
  },
  {
    model: 'ProductStRule',
    group: 'registries',
    where: (companyId) => ({ product: { companyId } }),
    keptWithRegistries: true,
  },
  {
    model: 'ProductItem',
    group: 'registries',
    where: (companyId) => ({ product: { companyId } }),
    keptWithRegistries: true,
  },
  // A composição sai antes do produto: a etapa "parte" aponta para outro.
  {
    model: 'ProductAssembly',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  {
    model: 'Product',
    label: 'Produtos',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  {
    model: 'Process',
    label: 'Processos',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  {
    model: 'MaterialImportLink',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  {
    model: 'Material',
    label: 'Materiais',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  // As leituras do contador saem com o bem (o banco apagaria junto; aqui a
  // prévia conta e a cópia de segurança guarda)
  {
    model: 'AssetReading',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },
  {
    model: 'Asset',
    label: 'Patrimônio',
    group: 'registries',
    where: (companyId) => ({ companyId }),
    keptWithRegistries: true,
  },

  // Folha.
  {
    model: 'PayrollItem',
    group: 'payroll',
    where: (companyId) => ({ payroll: { companyId } }),
  },
  {
    model: 'Payroll',
    label: 'Folhas de pagamento',
    group: 'payroll',
    where: (companyId) => ({ companyId }),
  },

  // Configurações (só com a opção de voltar ao padrão de conta nova).
  {
    model: 'CreditLimitPaymentCondition',
    group: 'settings',
    where: (companyId) => ({ creditLimitDefault: { companyId } }),
  },
  {
    model: 'CreditLimitDefault',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'BankAccountCashControl',
    group: 'settings',
    where: (companyId) => ({ bankAccount: { companyId } }),
  },
  {
    model: 'Installment',
    group: 'settings',
    where: (companyId) => ({ paymentCondition: { companyId } }),
  },
  {
    model: 'PaymentCondition',
    label: 'Condições de pagamento',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'BankAccount',
    label: 'Contas bancárias',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'SubCategory',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Nature',
    label: 'Naturezas financeiras',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Category',
    label: 'Categorias',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'SaleSeries',
    label: 'Séries de venda',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'QuotationTag',
    label: 'Etiquetas',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'Reasons',
    label: 'Motivos',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'AssetType',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PayrollSetup',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PayrollTemplate',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'SaleSettings',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'QuickSaleSettings',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  // A meta de vendas de cada vendedor (01/12/2026): sem linha, a base volta
  // a ser o resultado do vendedor
  {
    model: 'SalesGoal',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  // Modelos de mensagem e e-mail diário do acompanhamento (CRM fase 2)
  {
    model: 'FollowUpSettings',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'CashFront',
    label: 'Frentes de caixa',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'PricingParameters',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'CostBaseExpense',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  // Sem ela, os grupos de patrimônio padrão voltam a ser criados.
  {
    model: 'CostBaseSettings',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'AssetGroup',
    label: 'Grupos de patrimônio',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  // A etapa do tipo de tarefa aponta para o gerenciador: sai antes dele.
  {
    model: 'ProductionTaskStep',
    group: 'settings',
    where: (companyId) => ({ taskType: { companyId } }),
  },
  {
    model: 'ProductionTaskType',
    label: 'Tipos de tarefa da produção',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionManager',
    label: 'Gerenciadores de produção',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionFlow',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionCollaborator',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionCalendar',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionVehicle',
    label: 'Frota',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  // A limpeza do espaço dos arquivos (GP-49): o histórico e o automático
  {
    model: 'ProductionStorageCleanup',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  {
    model: 'ProductionStorageAuto',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
  // Os modelos do contrato de locação (LC-15): os dois padrão renascem na
  // primeira vez que a empresa abre o contrato
  {
    model: 'RentalContractModel',
    group: 'settings',
    where: (companyId) => ({ companyId }),
  },
];

/**
 * Modelos com `companyId` que o "zerar" nunca toca: a conta, os acessos, a
 * assinatura e a cobrança, o fiscal (certificado, emissores e numeração), as
 * trilhas de auditoria e a carga horária dos colaboradores por setor.
 */
export const KEPT_MODELS = [
  // O registro do Super Admin é da Atrupe, não da conta
  'SystemAdminAuditLog',
  // O aceite da novidade e do contrato é registro jurídico da empresa
  'ReleaseNoteAcceptance',
  'CompanyHistory',
  'CompanySector',
  'Role',
  'SellerProfile',
  'Employee',
  'Language',
  'ContactSource',
  'CompanyHiddenContactSource',
  'Plan',
  'Customer',
  'Subscription',
  'CouponUsage',
  'ContractAcceptance',
  'OwnershipTransfer',
  'OwnershipPeriod',
  'AcademyProgress',
  'UserActivity',
  'UserActivityEvent',
  // O bloqueio por acesso de robô ou IA (SEG-4) e os sinais que o motivaram:
  // zerar os dados não desbloqueia nem apaga a prova; só o Super Admin libera
  'AccessBlock',
  'AccessSignal',
  // A lista negra (SEG-4, 14/12/2026): zerar os dados não tira a empresa da
  // lista; só o Super Admin tira
  'AccessBlacklist',
  // A análise da conta de teste (proteção do cadastro): zerar os dados não
  // libera a conta nem apaga o aceite dos Termos e as telas que motivaram o
  // bloqueio; só o Super Admin libera
  'AccountReview',
  'TrialSignup',
  'TrialPageView',
  'AiConversation',
  'AiUsage',
  'AiAction',
  'AiNoticeState',
  'AiMorningEmail',
  'MigrationRun',
  'ImportLog',
  'InvoicyConfig',
  'InvoicyConfigHistory',
  'CfopConfig',
  'OperationNature',
  'NfseServico',
  'DigitalCertificate',
  'FiscalOnboardingRequest',
  'CompanyEnvironmentCredential',
  'CompanyDataReset',
  'CostAuditLog',
  'EmployeeWorkload',
];

/** Os passos que rodam com as opções escolhidas. */
export function stepsFor(options: ResetOptions): ResetStep[] {
  return RESET_STEPS.filter((step) => {
    if (step.group === 'settings') return options.restoreDefaults;
    // O vínculo nota × O.S. da etapa fiscal só roda quando as notas saem; o
    // da etapa de documentos roda sempre (sai com a O.S.).
    if (step.group === 'fiscal') return options.includeFiscalDocuments;
    if (step.keptWithRegistries) return !options.keepClientsAndProducts;
    if (step.keptWithSuppliers) return !options.keepSuppliers;
    return true;
  });
}

/** O nome do delegate do Prisma: o modelo com a inicial minúscula. */
export const delegateOf = (model: string) =>
  model.charAt(0).toLowerCase() + model.slice(1);
