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
 * uma referência obrigatória a um modelo apagado também.
 */

export type ResetGroup =
  | 'fiscal'
  | 'documents'
  | 'financial'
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
   * Mantém os clientes, os produtos e o patrimônio. Não combina com
   * `restoreDefaults`: as categorias e as condições de pagamento deles são
   * configurações.
   */
  keepClientsAndProducts: boolean;
  /**
   * Mantém também os fornecedores, com contatos, endereços e condições. Só
   * com `keepClientsAndProducts`: o contato pode ser dos dois.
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
  {
    model: 'Order',
    label: 'Ordens de serviço',
    group: 'documents',
    where: byQuotation,
  },
  { model: 'DeliveryInfo', group: 'documents', where: byQuotation },
  { model: 'QuotationHistory', group: 'documents', where: byQuotation },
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
    model: 'Transaction',
    label: 'Movimentações de caixa',
    group: 'financial',
    where: (companyId) => ({ cashRegister: { companyId } }),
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
  {
    model: 'Product',
    label: 'Produtos',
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
];

/**
 * Modelos com `companyId` que o "zerar" nunca toca: a conta, os acessos, a
 * assinatura e a cobrança, o fiscal (certificado, emissores e numeração) e as
 * trilhas de auditoria.
 */
export const KEPT_MODELS = [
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
  // A análise da conta de teste (proteção do cadastro): zerar os dados não
  // libera a conta nem apaga o aceite dos Termos e as telas que motivaram o
  // bloqueio; só o Super Admin libera
  'AccountReview',
  'TrialSignup',
  'TrialPageView',
  'AiConversation',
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
