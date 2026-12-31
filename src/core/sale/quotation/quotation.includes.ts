import { PAPER_SELECT } from '../../material/paper';
import { PRINT_PRODUCT_SELECT } from '../../material/print-count';

/**
 * Includes reutilizáveis para queries de Quotation
 * Extraídos do método findOne() para melhor manutenibilidade
 */

export const QUOTATION_SERIES_SELECT = {
  id: true,
  title: true,
  code: true,
  currentBudgetNumber: true,
  // Para a tela saber se o vendedor define o faturamento (01/12/2026)
  billing: true,
} as const;

export const QUOTATION_ORDER_SELECT = {
  id: true,
} as const;

export const QUOTATION_CLIENT_SELECT = {
  id: true,
  type: true,
  name: true,
  status: true,
  cnpj: true,
  cpf: true,
  email: true,
  phone: true,
  // O WhatsApp do orçamento usa o celular; sem ele, o telefone (30/12/2026)
  mobile: true,
} as const;

export const QUOTATION_SELLER_INCLUDE = {
  user: {
    select: {
      id: true,
      name: true,
    },
  },
  sellerProfile: {
    select: {
      maxDiscount: true,
      // "Somente enviar ao caixa" (FC-12.1): a tela esconde o "Cobrar"
      onlySendToCash: true,
    },
  },
} as const;

export const QUOTATION_CONTACT_SELECT = {
  id: true,
  name: true,
} as const;

export const QUOTATION_CONTACT_SOURCE_SELECT = {
  id: true,
  name: true,
} as const;

export const QUOTATION_SUB_COMPANY_SELECT = {
  id: true,
  name: true,
  cnpj: true,
} as const;

export const QUOTATION_CLIENT_ADDRESS_SELECT = {
  id: true,
  street: true,
  number: true,
  complement: true,
  neighborhood: true,
  city: true,
  state: true,
  zipcode: true,
  type: true,
} as const;

export const QUOTATION_DELIVERY_INFO_SELECT = {
  id: true,
  deliveryType: true,
  daysAfterApproval: true,
  estimatedDate: true,
  cost: true,
  value: true,
  notes: true,
  supplier: true,
  modality: true,
  clientAddressId: true,
  createdAt: true,
  updatedAt: true,
  clientAddress: {
    select: {
      id: true,
      street: true,
      number: true,
      complement: true,
      neighborhood: true,
      city: true,
      state: true,
      zipcode: true,
      type: true,
    },
  },
} as const;

export const QUOTATION_PAYMENT_CONDITION_SELECT = {
  id: true,
  name: true,
} as const;

export const QUOTATION_COMMISSION_SELECT = {
  type: true,
  supplier: {
    select: {
      id: true,
      name: true,
    },
  },
  transferMethod: true,
  commissionValue: true,
  totalCommission: true,
  commissionType: true,
} as const;

export const QUOTATION_PAYMENT_SELECT = {
  id: true,
  type: true,
  billing: true,
  discountValue: true,
  discountType: true,
  discountTotal: true,
  downPayment: true,
  downPaymentConditionId: true,
  downPaymentDueDate: true,
  downPaymentAdditionalFee: true,
  installmentQty: true,
  minInstallmentQty: true,
  maxInstallmentQty: true,
  mainAdditionalFee: true,
  additionalFeeType: true,
  paymentCondition: {
    select: {
      id: true,
      name: true,
      generateInvoice: true,
      invoiceType: true,
    },
  },
  totalValue: true,
  finalValue: true,
  description: true,
  commission: {
    select: {
      type: true,
      supplier: {
        select: {
          id: true,
          name: true,
        },
      },
      transferMethod: true,
      commissionValue: true,
      totalCommission: true,
      commissionType: true,
    },
  },
  quotationInstallment: {
    include: {
      paymentCondition: true,
    },
  },
} as const;

export const QUOTATION_PRODUCT_ITEM_SELECT = {
  id: true,
  productItemId: true,
  name: true,
  unitKind: true,
  salePrice: true,
  quantity: true,
  originalQuantity: true,
  unitCost: true,
  totalValue: true,
  weight: true,
  width: true,
  height: true,
  duration: true,
  length: true,
  distance: true,
  volume: true,
} as const;

/** O que sai da linha acrescentada no item: sem custo e sem retrato (ORC-7). */
export const LINE_VIEW_SELECT = {
  id: true,
  kind: true,
  name: true,
  sector: true,
  tags: true,
  price: true,
  followsBase: true,
  measure: true,
  // O campo informado na venda (folhas por apostila), para editar a linha
  fields: true,
  processId: true,
  productId: true,
  // A linha que é um complemento do produto do item (20/12/2026)
  product: { select: { isComplement: true } },
} as const;

export const QUOTATION_PRODUCT_SELECT = {
  id: true,
  notes: true,
  imageUrl: true,
  imageSize: true,
  discount: true,
  technicalDescription: true,
  discountType: true,
  finalValue: true,
  allowEditDescription: true,
  allowEditValues: true,
  product: {
    select: {
      id: true,
      name: true,
      imageUrl: true,
      // Produto inativo no orçamento aberto (PAD-7) e a marca da composição
      isActive: true,
      // A marca discreta do produto terceirizado (T-3, T-5)
      isOutsourced: true,
      // A contagem de folhas da gráfica rápida (12/11/2026)
      ...PRINT_PRODUCT_SELECT,
      // A locação (área 14): o tipo, o bem único e os dados do ponto
      structure: true,
      rentalSingle: true,
      rentalSpot: true,
      // As faixas de quantidade do produto, para o preço base (FQ-1, ALT-8)
      priceTiers: {
        where: { variationId: null },
        select: { from: true, unitPrice: true },
      },
      assemblies: {
        where: { variationKey: '' },
        select: { status: true, _count: { select: { blocks: true } } },
      },
    },
  },
  productId: true,
  // A locação no item (área 14)
  rentalStart: true,
  rentalEnd: true,
  rentalDays: true,
  // O material de venda direta (ORG-1): o material, a variação e o preço
  materialId: true,
  unitPrice: true,
  material: {
    select: {
      id: true,
      name: true,
      unit: true,
      active: true,
      sector: { select: { name: true } },
    },
  },
  materialVariation: { select: { id: true, brand: true, color: true } },
  // O item montado na hora (ORC-11): o rascunho, a medida e quantas etapas
  draftId: true,
  draft: {
    select: {
      id: true,
      width: true,
      height: true,
      assembly: { select: { _count: { select: { blocks: true } } } },
    },
  },
  origin: true,
  addition: true,
  // As escolhas da composição; o retrato (snapshot) tem custo e fica fora
  composition: true,
  // A sangria do item (gráfica rápida, 12/11/2026)
  printSpec: true,
  // O fornecedor do terceirizado nesta venda (12/11/2026)
  supplier: { select: { id: true, name: true } },
  // As linhas acrescentadas (ORC-5), sem custo nem retrato (ORC-7)
  linesTotal: true,
  lines: {
    select: LINE_VIEW_SELECT,
    orderBy: { createdAt: 'asc' },
  },
  // A variação e o papel dela: o item conta as folhas (Papéis no LITE)
  variation: {
    select: {
      id: true,
      name: true,
      // O preço da variação vale no lugar do produto no preço base (ALT-8)
      unitPrice: true,
      paper: { select: PAPER_SELECT },
    },
  },
  description: true,
  quantity: true,
  totalValue: true,
  items: {
    select: {
      id: true,
      productItemId: true,
      name: true,
      unitKind: true,
      salePrice: true,
      quantity: true,
      originalQuantity: true,
      unitCost: true,
      totalValue: true,
      weight: true,
      width: true,
      height: true,
      duration: true,
      length: true,
      distance: true,
      volume: true,
      productItem: {
        select: {
          salePrice: true,
          // O preço do cadastro por unidade bruta, para o preço base (ALT-8)
          unitCost: true,
        },
      },
    },
    orderBy: {
      createdAt: 'asc' as const,
    },
  },
} as const;

/**
 * Include completo para findOne()
 * Usado para buscar todos os dados necessários de um orçamento
 */
export const QUOTATION_FIND_ONE_INCLUDE = {
  series: {
    select: QUOTATION_SERIES_SELECT,
  },
  // Motivo da rejeição (24/10/2026)
  reasons: { select: { id: true, reason: true } },
  // A fase da negociação: o orçamento aberto a mostra como a lista (30/12/2026)
  tag: { select: { id: true, title: true, color: true } },
  order: {
    select: QUOTATION_ORDER_SELECT,
  },
  client: {
    select: QUOTATION_CLIENT_SELECT,
  },
  seller: {
    include: QUOTATION_SELLER_INCLUDE,
  },
  contact: {
    select: QUOTATION_CONTACT_SELECT,
  },
  contactSource: {
    select: QUOTATION_CONTACT_SOURCE_SELECT,
  },
  subCompany: {
    select: QUOTATION_SUB_COMPANY_SELECT,
  },
  deliveryInfo: {
    select: QUOTATION_DELIVERY_INFO_SELECT,
  },
  quotationPayment: {
    select: QUOTATION_PAYMENT_SELECT,
  },
  quotationProduct: {
    select: QUOTATION_PRODUCT_SELECT,
    orderBy: {
      createdAt: 'asc' as const,
    },
  },
};
