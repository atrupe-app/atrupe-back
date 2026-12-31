import { chosenMaterialsOf } from '../quotation/quotation-pdf.transformers';
import { parseSpot } from '../../rental/rental-product';
import { itemProductName, itemValuesOf } from '../quotation/item-origin';
import { SheetCountPaper } from '../../material/sheet-count';
import { PrintProduct, itemPrintCounts } from '../../material/print-count';
/**
 * Transformadores para dados de Order
 * Extraídos do método findOne() para melhor testabilidade
 */

type OrderRaw = {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  canceledAt: Date | null;
  deliveredAt: Date | null;
  status: string;
  quotation: QuotationRaw;
  nfes: any[];
  nfces: any[];
  nfses: any[];
};

type QuotationRaw = {
  approvalPending?: unknown;
  id: string;
  companyId: string;
  sellerId: string;
  quotationNumber: number;
  description: string | null;
  status: string;
  totalValue: number;
  createdAt: Date;
  dueDate: Date | null;
  approvedAt: Date | null;
  finishedAt: Date | null;
  quickSale: boolean;
  series: { id: string; title: string; code: string } | null;
  seller: {
    id: string;
    name: string | null;
    user: { id: string; name: string };
  } | null;
  contact: { id: string; name: string } | null;
  contactSource: { id: string; name: string } | null;
  company: { id: string; name: string; cnpj: string } | null;
  client: ClientRaw | null;
  deliveryInfo: DeliveryInfoRaw | null;
  quotationProduct: QuotationProductRaw[];
  tag: { id: string; title: string; color: string } | null;
  quotationPayment: QuotationPaymentRaw | null;
  receivable: any[];
  payable: any[];
};

type ClientRaw = {
  id: string;
  type: string;
  name: string;
  corporateName: string | null;
  status: string;
  cnpj: string | null;
  cpf: string | null;
  email: string | null;
  phone: string | null;
  address: AddressRaw[] | null;
};

type DeliveryInfoRaw = {
  id: string;
  deliveryType: string;
  daysAfterApproval: number | null;
  estimatedDate: Date | null;
  cost: number | null;
  value: number | null;
  notes: string | null;
  modality: string | null;
  clientAddressId: string | null;
  clientAddress: AddressRaw | null;
  supplier: { id: string; name: string } | null;
  deliverySchedule: { status: string } | null;
};

type AddressRaw = {
  id: string;
  street: string;
  number: string;
  complement: string | null;
  neighborhood: string;
  city: string;
  state: string;
  zipcode: string;
  type: string;
};

type QuotationProductRaw = {
  id: string;
  // Nulo no material de venda direta e no item montado na hora
  productId: string | null;
  totalValue?: number | null;
  unitPrice?: number | null;
  material?: { name: string } | null;
  materialVariation?: { brand: string; color: string } | null;
  // A variação e o papel dela (Papéis no LITE)
  variation?: { name: string; paper: SheetCountPaper | null } | null;
  // As escolhas da composição, o retrato dela e as linhas do item
  composition?: unknown;
  snapshot?: { data: unknown } | null;
  lines?: { id: string; name: string; sector: string; tags: unknown }[];
  description: string | null;
  allowEditDescription: boolean;
  allowEditValues: boolean;
  technicalDescription: string | null;
  notes: string | null;
  discountType: string | null;
  discount: number;
  quantity: number;
  finalValue: number;
  imageUrl: string | null;
  // Com o que a contagem de folhas lê (gráfica rápida, 12/11/2026)
  product:
    | ({
        name: string;
        imageUrl: string | null;
        isService: boolean;
        // A locação (área 14): o tipo e os dados do ponto
        structure?: string;
        rentalSpot?: unknown;
      } & Partial<PrintProduct>)
    | null;
  printSpec?: unknown;
  rentalStart?: Date | null;
  rentalEnd?: Date | null;
  rentalDays?: number | null;
  items: ProductItemRaw[];
};

type ProductItemRaw = {
  id: string;
  productItemId: string;
  name: string;
  unitKind: string | null;
  quantity: number;
  originalQuantity: number;
  unitCost: number | null;
  totalValue: number;
  weight: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  length: number | null;
  distance: number | null;
  volume: number | null;
};

type QuotationPaymentRaw = {
  id: string;
  type: string;
  billing: string;
  discountValue: number | null;
  discountType: string | null;
  discountTotal: number | null;
  downPayment: number;
  downPaymentConditionId: string | null;
  downPaymentDueDate: Date | null;
  downPaymentAdditionalFee: number | null;
  installmentQty: number;
  minInstallmentQty: number;
  maxInstallmentQty: number;
  mainAdditionalFee: number | null;
  additionalFeeType: string | null;
  totalValue: number;
  finalValue: number;
  description: string | null;
  commission: CommissionRaw | null;
  paymentCondition: { id: string; name: string } | null;
  quotationInstallment: InstallmentRaw[];
};

type CommissionRaw = {
  type: string;
  supplier: { id: string; name: string };
  transferMethod: string;
  commissionValue: number;
  commissionType: string;
  totalCommission: number;
};

type InstallmentRaw = {
  id: string;
  dueDate: Date;
  paymentConditionId: string;
  additionalFee: number;
  value: number;
};

// ============================================================
// TRANSFORMER FUNCTIONS
// ============================================================

export function transformOrderSeries(
  series: QuotationRaw['series'],
  quotationNumber: number,
) {
  if (!series) return null;
  return {
    id: series.id,
    name: series.title,
    code: series.code,
    quotation: quotationNumber,
  };
}

export function transformOrderSeller(seller: QuotationRaw['seller']) {
  if (!seller) return null;
  return {
    id: seller.id,
    name: seller.name ?? seller.user.name,
  };
}

export function transformOrderContact(contact: QuotationRaw['contact']) {
  if (!contact) return null;
  return {
    id: contact.id,
    name: contact.name,
  };
}

export function transformOrderCompany(company: QuotationRaw['company']) {
  if (!company) return null;
  return {
    id: company.id,
    name: company.name,
    cnpj: company.cnpj,
  };
}

export function transformOrderClient(client: ClientRaw | null) {
  if (!client) return null;
  return {
    id: client.id,
    type: client.type,
    name: client.name,
    // Razão social e endereço são os dados do tomador na emissão de NFS-e.
    // Este transformer é uma segunda whitelist depois do select do Prisma:
    // incluir os campos só no select não bastava, eles eram descartados aqui.
    corporateName: client.corporateName,
    status: client.status,
    cnpj: client.cnpj,
    cpf: client.cpf,
    email: client.email,
    phoneNumber: client.phone,
    // `phone` além de `phoneNumber`: a tela de emissão lê `phone`, e sem ele o
    // telefone do tomador aparecia vazio.
    phone: client.phone,
    address: client.address ?? [],
  };
}

export function transformOrderTag(tag: QuotationRaw['tag']) {
  if (!tag) return null;
  return {
    id: tag.id,
    text: tag.title,
    color: tag.color,
  };
}

export function transformOrderDeliveryInfo(
  deliveryInfo: DeliveryInfoRaw | null,
) {
  if (!deliveryInfo) return null;
  return {
    id: deliveryInfo.id,
    status: deliveryInfo.deliverySchedule?.status,
    type: deliveryInfo.deliveryType,
    timeFrame: deliveryInfo.daysAfterApproval,
    estimateDate: deliveryInfo.estimatedDate,
    cost: deliveryInfo.cost,
    value: deliveryInfo.value,
    notes: deliveryInfo.notes,
    modality: deliveryInfo.modality,
    clientAddressId: deliveryInfo.clientAddressId,
    clientAddress: deliveryInfo.clientAddress
      ? {
          id: deliveryInfo.clientAddress.id,
          street: deliveryInfo.clientAddress.street,
          number: deliveryInfo.clientAddress.number,
          complement: deliveryInfo.clientAddress.complement,
          neighborhood: deliveryInfo.clientAddress.neighborhood,
          city: deliveryInfo.clientAddress.city,
          state: deliveryInfo.clientAddress.state,
          zipcode: deliveryInfo.clientAddress.zipcode,
          type: deliveryInfo.clientAddress.type,
        }
      : null,
    supplier: deliveryInfo.supplier
      ? {
          id: deliveryInfo.supplier.id,
          name: deliveryInfo.supplier.name,
        }
      : null,
  };
}

/** O resumo das escolhas; no item montado na hora, os materiais escolhidos. */
const choicesOf = (qp: QuotationProductRaw): string[] => {
  const summary = (qp.composition as { summary?: unknown } | null)?.summary;
  return Array.isArray(summary) && summary.length
    ? (summary as string[])
    : chosenMaterialsOf(qp.snapshot);
};

export function transformOrderItem(qp: QuotationProductRaw) {
  // O item sem produto (material, montado na hora) tem o valor nele mesmo
  const { unitValue, totalValue } = itemValuesOf(qp);

  const image = (() => {
    if (qp.imageUrl) {
      const isOriginal = qp.imageUrl === qp.product?.imageUrl;
      return { url: qp.imageUrl, original: isOriginal };
    }
    return { url: qp.product?.imageUrl ?? null, original: true };
  })();

  return {
    id: qp.id,
    description: qp.description,
    allowEditDescription: qp.allowEditDescription,
    allowEditValues: qp.allowEditValues,
    technicalDescription: qp.technicalDescription,
    notes: qp.notes,
    discountType: qp.discountType,
    discount: qp.discount,
    unitValue,
    totalValue,
    finalValue: qp.finalValue,
    image,
    // A variação com papel: peças por folha e folhas do item, sem custo
    // (Papéis no LITE, 13/10/2026); nula sem papel
    // Sangria, folhas de acerto, bloco e apostila (gráfica rápida, 12/11/2026):
    // uma contagem por parte impressa; sheetCount é a primeira
    sheetCount: itemPrintCounts(qp)[0] ?? null,
    sheetCounts: itemPrintCounts(qp),
    // O que o vendedor escolheu e o que acrescentou no item: a tela da O.S.
    // não mostrava, e o pedido ficava sem a cor e sem o processo (31/12/2026)
    choices: choicesOf(qp),
    lines: (qp.lines ?? []).map(({ id, name, sector, tags }) => ({
      id,
      name,
      sector,
      tags: Array.isArray(tags) ? (tags as string[]) : [],
    })),
    // A locação na O.S. (área 14): o período, para o contrato e o Renovar
    rental:
      qp.product?.structure === 'RENTAL'
        ? {
            start: qp.rentalStart ?? null,
            end: qp.rentalEnd ?? null,
            days: qp.rentalDays ?? null,
            spot: parseSpot(qp.product.rentalSpot),
          }
        : null,
    product: {
      originalProductId: qp.productId ?? null,
      name: itemProductName(qp),
      isService: qp.product?.isService || false,
      quantity: qp.quantity,
      unitValue,
      finalValue: totalValue,
      compositions: qp.items.map((item) => ({
        id: item.id,
        originalCompositionId: item.productItemId,
        name: item.name,
        unitKind: item.unitKind,
        quantity: item.quantity,
        originalQuantity: item.originalQuantity,
        unitValue: item.unitCost || 0,
        totalValue: item.totalValue,
        weight: item.weight,
        width: item.width,
        height: item.height,
        duration: item.duration,
        length: item.length,
        distance: item.distance,
        volume: item.volume,
      })),
    },
  };
}

export function transformOrderItems(quotationProducts: QuotationProductRaw[]) {
  return quotationProducts.map(transformOrderItem);
}

export function transformOrderPaymentConditions(
  payment: QuotationPaymentRaw | null,
) {
  if (!payment) return null;

  return {
    id: payment.id,
    type: payment.type,
    billing: payment.billing,
    discount: {
      discountValue: payment.discountValue || 0,
      discountType: payment.discountType || 'VALUE',
      discountTotal: payment.discountTotal || 0,
    },
    installmentQty: payment.installmentQty,
    minInstallmentQty: payment.minInstallmentQty,
    maxInstallmentQty: payment.maxInstallmentQty,
    mainAdditionalFee: payment.mainAdditionalFee,
    additionalFeeType: payment.additionalFeeType,
    hasDownPayment: payment.downPayment > 0,
    downPayment:
      payment.downPayment > 0
        ? {
            amount: payment.downPayment,
            dueDate: payment.downPaymentDueDate,
            additionalFee: payment.downPaymentAdditionalFee,
            paymentConditionId: payment.downPaymentConditionId,
          }
        : null,
    paymentCondition: payment.paymentCondition
      ? {
          id: payment.paymentCondition.id,
          name: payment.paymentCondition.name,
        }
      : null,
    totalValue: payment.totalValue,
    finalValue: payment.finalValue,
    description: payment.description,
    commission: payment.commission
      ? {
          type: payment.commission.type,
          supplier: {
            id: payment.commission.supplier.id,
            name: payment.commission.supplier.name,
          },
          transferMethod: payment.commission.transferMethod,
          commissionValue: payment.commission.commissionValue,
          commissionType: payment.commission.commissionType,
          totalCommission: payment.commission.totalCommission,
        }
      : null,
    installments:
      payment.quotationInstallment.length > 0
        ? payment.quotationInstallment.map((installment, index) => ({
            id: installment.id,
            installmentNumber: index + 1,
            dueDate: installment.dueDate,
            paymentConditionId: installment.paymentConditionId,
            additionalFee: installment.additionalFee,
            amount: installment.value,
          }))
        : null,
  };
}

/** Marca as linhas da previa como canceladas, sem mexer no resto. */
function marcarLinhasCanceladas(financialTableData: any) {
  const marcar = (linhas: any[]) =>
    (linhas || []).map((linha) => ({ ...linha, status: 'CANCELED' }));

  return {
    ...financialTableData,
    payment: marcar(financialTableData?.payment),
    commission: marcar(financialTableData?.commission),
    delivery: marcar(financialTableData?.delivery),
  };
}

export function transformOrderFinancial(
  receivables: any[],
  financialTableData: any,
  orderStatus?: string,
) {
  const faturado = receivables.length > 0;
  const cancelada = orderStatus === 'CANCELED';

  // Sem recebivel, a tabela abaixo e uma previa montada a partir do
  // orcamento, nao cobranca de verdade. Numa O.S. cancelada ela aparecia
  // como 'Faturamento Pendente' com parcelas 'Pendente', prometendo um
  // recebimento que nao existe e nunca vai existir.
  if (!faturado && cancelada) {
    return {
      status: 'CANCELED',
      ...marcarLinhasCanceladas(financialTableData),
    };
  }

  return {
    status: faturado ? 'BILLED' : 'BILLING_PENDING',
    ...financialTableData,
  };
}

export function transformOrderQuotation(
  quotation: QuotationRaw,
  financialTableData: any,
  orderStatus?: string,
) {
  return {
    id: quotation.id,
    description: quotation.description,
    createdAt: quotation.createdAt,
    approvedAt: quotation.approvedAt,
    finishedAt: quotation.finishedAt,
    status: quotation.status,
    dueDate: quotation.dueDate,
    totalValue: quotation.totalValue,
    contactSource: quotation.contactSource,
    quickSale: quotation.quickSale || false,
    // A aprovação que ficou pela metade (29/12/2026): a tela avisa e
    // oferece tentar de novo; nulo, nada pendente
    approvalPending: quotation.approvalPending ?? null,
    serie: transformOrderSeries(quotation.series, quotation.quotationNumber),
    seller: transformOrderSeller(quotation.seller),
    contact: transformOrderContact(quotation.contact),
    company: transformOrderCompany(quotation.company),
    deliveryInfo: transformOrderDeliveryInfo(quotation.deliveryInfo),
    client: transformOrderClient(quotation.client),
    tag: transformOrderTag(quotation.tag),
    quotationItems: transformOrderItems(quotation.quotationProduct),
    paymentConditions: transformOrderPaymentConditions(
      quotation.quotationPayment,
    ),
    financial: transformOrderFinancial(
      quotation.receivable,
      financialTableData,
      orderStatus,
    ),
  };
}

/**
 * Função principal de transformação
 * Converte dados brutos do Prisma para formato de resposta da API
 */
export function transformOrderToResponse(
  order: OrderRaw,
  financialTableData: any,
) {
  return {
    id: order.id,
    companyId: order.quotation.companyId,
    sellerId: order.quotation.sellerId,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    canceledAt: order.canceledAt,
    cancelReason: (order as any).cancelReason ?? null,
    deliveredAt: order.deliveredAt,
    status: order.status,
    quotation: transformOrderQuotation(
      order.quotation,
      financialTableData,
      order.status,
    ),
    nfes: order.nfes || [],
    nfces: order.nfces || [],
    nfses: order.nfses || [],
  };
}
