import { assertPeriodFree, rentalItemData } from '../../rental/rental-item';
import { SoldCharge, soldAmounts } from '../../assembly/charge-breakdown';
import { priceChanged } from '../../assembly/composition-price';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  HttpException,
  Optional,
} from '@nestjs/common';
import { ComposedItemService } from './composed-item.service';
import { PrismaService } from 'nestjs-prisma';
import { Prisma } from '@prisma/client';
import { ProductSaleService } from '../../assembly/product-sale.service';
import {
  VARIATION_WITHOUT_PRICE,
  isPrintStructure,
  variationForSale,
} from '../../product-variation/product-variation.service';
import { SaleChoicesDto } from '../../assembly/dto/sale.dto';
import { AddItemDto } from './dto/create-quotation.dto';
import { UpdateItemDto } from './dto/update-quotation.dto';
import { calculateFinalValue, DEFAULT_IMAGE_SIZE } from './quotation.utils';
import {
  APPROVED_WITH_STOCK,
  copyItemLines,
  QuotationLinesService,
} from './quotation-lines.service';
import { minimumCharge } from './item-price';
import { itemValue, recalculateQuotationTotal } from './quotation-totals';
import {
  wholeCents,
  wholeCentsOrSame,
} from '../../financial/utils/whole-cents';
import {
  AddMaterialItemDto,
  UpdateMaterialItemDto,
} from './dto/material-item.dto';
import { materialItemName } from './item-origin';
import { QUOTATION_PRODUCT_SELECT } from './quotation.includes';
import { transformQuotationItem } from './quotation.transformers';

// Os status em que o orçamento segura o bem único da locação
const RENTAL_HOLDING_STATUSES: string[] = [
  'DONE',
  'APPROVED',
  'PENDING_PAYMENT',
];

/**
 * O valor do item: o desconto sobre o total e, por fora, o acréscimo
 * (ALT-25) e as linhas acrescentadas (ORC-5).
 */
export const itemFinalValue = itemValue;

// As escolhas vêm de classes de DTO: no banco vão como JSON simples
export const SUPPLIER_NOT_OF_PRODUCT =
  'Este fornecedor não está no cadastro do produto terceirizado. Escolha um dos fornecedores do produto, ou acrescente este no cadastro do produto.';
const asJson = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

/**
 * Os valores que a tela manda para o item, em centavos inteiros
 * (01/01/2027): o preço por m² vezes a medida chega com fração (R$
 * 91,354437) e era gravado assim. O preço por unidade (`unitCost`) fica com
 * a fração dele; o total da linha e o do item, não.
 */
export function wholeItemValues(data: {
  totalValue?: number | null;
  finalValue?: number | null;
  items?: { salePrice?: number | null; totalValue?: number | null }[];
}) {
  data.totalValue = wholeCentsOrSame(data.totalValue);
  data.finalValue = wholeCentsOrSame(data.finalValue);
  for (const line of data.items ?? []) {
    line.salePrice = wholeCentsOrSame(line.salePrice);
    line.totalValue = wholeCentsOrSame(line.totalValue);
  }
}

type ItemMeasureSource = {
  width?: number | null;
  height?: number | null;
  quantity?: number | null;
} & Partial<SoldCharge>;

/**
 * A medida da composição do item, a mesma que a janela do orçamento simula:
 * a largura, a altura e as peças da primeira linha. No produto de um item a
 * quantidade da linha já é o total ("4 un · 1 × 0,5 m" com o produto em 1);
 * no de vários itens ela é por unidade do produto. Antes ia só a quantidade
 * do produto, e os quatro adesivos saíam com o custo de um (29/10/2026).
 */
export function compositionMeasure(
  productQuantity: number,
  items: ItemMeasureSource[],
) {
  const first = items[0];
  const pieces = first?.quantity || 0;
  return {
    quantity: !pieces
      ? productQuantity
      : items.length > 1
        ? pieces * productQuantity
        : pieces,
    width: first?.width || undefined,
    height: first?.height || undefined,
  };
}

export { VARIATION_WITHOUT_PRICE };

// O item sem produto (material, montado na hora; Fase 4.4 e 4.5)
/** O que não muda no item da O.S. aprovada (GP-51, 23/11/2026). */
const APPROVED_LOCKED_FIELDS = [
  'quantity',
  'totalValue',
  'finalValue',
  'discount',
  'discountType',
  'addition',
  'items',
  'variationId',
  'composition',
  'rentalStart',
  'printSpec',
] as const;

export const MATERIAL_ITEM_NOT_OPEN =
  'Só dá para mexer no item com o orçamento em digitação';
export const ITEM_WITHOUT_PRODUCT =
  'Este item não tem produto do cadastro: a variação, a composição e as medidas não mudam por aqui';

/**
 * QuotationItemsService
 * Responsável por gerenciamento de produtos/itens do orçamento.
 */
@Injectable()
export class QuotationItemsService {
  private readonly logger = new Logger(QuotationItemsService.name);

  constructor(
    private prisma: PrismaService,
    private productSale: ProductSaleService,
    private lines: QuotationLinesService,
    // Copia o rascunho do item montado ao duplicar o item (ORC-11)
    @Optional() private composed?: ComposedItemService,
  ) {}

  /**
   * A variação do item (PV-3, PV-6): precisa ser do produto. Na inclusão,
   * o produto de um item com variações exige uma.
   */
  private async variationFor(
    productId: string,
    variationId: string | null | undefined,
    required: boolean,
  ) {
    const variations = await this.prisma.productVariation.findMany({
      where: { productId },
      select: { id: true },
    });
    if (variationId) {
      if (!variations.some((item) => item.id === variationId)) {
        throw new NotFoundException('Variação não encontrada');
      }
      // Na gráfica, a variação sem preço não fica à venda (Maicol,
      // 15/12/2026). Só na inclusão: o item já lançado segue como está
      if (required) await this.assertVariationForSale(productId, variationId);
      return variationId;
    }
    if (required && variations.length) {
      throw new BadRequestException('Escolha a variação do produto');
    }
    return null;
  }

  private async assertVariationForSale(productId: string, variationId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        structure: true,
        items: {
          select: { unitCost: true },
          orderBy: { position: 'asc' },
          take: 1,
        },
        variations: {
          where: { id: variationId },
          select: { unitPrice: true, _count: { select: { priceTiers: true } } },
        },
      },
    });
    const variation = product?.variations[0];
    if (!product || !variation) return;
    const forSale = variationForSale({
      print: isPrintStructure(product.structure),
      productUnitPrice: product.items[0]?.unitCost ?? null,
      unitPrice: variation.unitPrice,
      tiers: variation._count.priceTiers,
    });
    if (!forSale) throw new BadRequestException(VARIATION_WITHOUT_PRICE);
  }

  /**
   * A composição escolhida e o retrato da venda (ORC-10). Com escolhas, o
   * erro delas volta para a tela; sem escolhas, o produto com composição
   * liberada ganha o retrato com as escolhas padrão, e uma falha aqui não
   * impede a venda.
   */
  private async compositionFor(
    companyId: string,
    productId: string,
    variationId: string | null,
    quantity: number,
    items: ItemMeasureSource[],
    choices: SaleChoicesDto | undefined,
  ) {
    const measure = compositionMeasure(quantity, items);
    // Quanto o item vendeu de cada linha de cobrança (10 m², 4 h)
    const sold = soldAmounts(
      quantity,
      items.filter((line): line is SoldCharge => !!line.productItemId),
    );
    if (choices) {
      return this.productSale.itemComposition(
        companyId,
        productId,
        variationId,
        measure,
        choices,
        sold,
      );
    }
    const released = await this.prisma.productAssembly.findFirst({
      where: { productId, status: 'RELEASED', blocks: { some: {} } },
      select: { id: true },
    });
    if (!released) return null;
    try {
      return await this.productSale.itemComposition(
        companyId,
        productId,
        variationId,
        measure,
        {},
        sold,
      );
    } catch (error) {
      this.logger.warn(
        `Retrato da composição do produto ${productId} não calculado: ${error.message}`,
      );
      return null;
    }
  }

  /**
   * O preço do material de venda direta (ORG-1): o da variação, senão o do
   * material. Só material ativo e de venda direta da empresa.
   */
  private async materialSale(
    companyId: string,
    materialId: string,
    variationId: string | null | undefined,
    quantity: number,
  ) {
    const material = await this.prisma.material.findFirst({
      where: { id: materialId, companyId, active: true, directSale: true },
      include: { variations: true },
    });
    if (!material) throw new NotFoundException('Material não encontrado');
    if (material.variations.length && !variationId) {
      throw new BadRequestException('Escolha a variação do material');
    }
    const variation = variationId
      ? material.variations.find((item) => item.id === variationId)
      : null;
    if (variationId && !variation) {
      throw new NotFoundException('Variação não encontrada');
    }
    const unitPrice = variation?.price ?? material.price;
    if (unitPrice === null || unitPrice === undefined) {
      throw new BadRequestException('Este material está sem preço de venda');
    }
    return {
      material,
      variation,
      unitPrice,
      totalValue: Math.round(unitPrice * quantity),
      description: materialItemName(material, variation),
    };
  }

  /** O item como o detalhe do orçamento devolve. */
  private async itemView(itemId: string) {
    const item = await this.prisma.quotationProduct.findUnique({
      where: { id: itemId },
      select: QUOTATION_PRODUCT_SELECT,
    });
    return item ? transformQuotationItem(item) : null;
  }

  /**
   * O material de venda direta como item do orçamento (ORG-1, Fase 4.4): a
   * unidade e o preço do material (ou da variação), sem produto do cadastro.
   * O fiscal sai do material na nota e o relatório o põe no setor dele.
   */
  async addMaterialItem(quotationId: string, dto: AddMaterialItemDto) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      select: { id: true, companyId: true, status: true },
    });
    if (!quotation) throw new NotFoundException('Orçamento não encontrado');
    if (quotation.status !== 'OPEN') {
      throw new BadRequestException(MATERIAL_ITEM_NOT_OPEN);
    }
    const sale = await this.materialSale(
      quotation.companyId,
      dto.materialId,
      dto.variationId,
      dto.quantity,
    );
    const item = await this.prisma.quotationProduct.create({
      data: {
        quotationId,
        origin: 'MATERIAL',
        materialId: sale.material.id,
        materialVariationId: sale.variation?.id ?? null,
        unitPrice: sale.unitPrice,
        quantity: dto.quantity,
        description: sale.description,
        totalValue: sale.totalValue,
        finalValue: sale.totalValue,
        // O preço é o do cadastro do material: o desconto fica no item
        allowEditValues: false,
      },
      select: { id: true },
    });
    await this.recalculateQuotationTotalValue(quotationId);
    return this.itemView(item.id);
  }

  /**
   * Muda a quantidade (e a variação) do item de material e refaz o valor
   * pelo preço de hoje. Na O.S. aprovada, só numa conta sem estoque.
   */
  async updateMaterialItem(itemId: string, dto: UpdateMaterialItemDto) {
    const item = await this.prisma.quotationProduct.findUnique({
      where: { id: itemId },
      include: { quotation: { select: { companyId: true, status: true } } },
    });
    if (!item || item.origin !== 'MATERIAL' || !item.materialId) {
      throw new NotFoundException('Item não encontrado');
    }
    const editable =
      item.quotation.status === 'OPEN' ||
      (item.quotation.status === 'APPROVED' &&
        (await this.lines.approvedEditable(item.quotation.companyId)));
    if (!editable) throw new BadRequestException(MATERIAL_ITEM_NOT_OPEN);

    const sale = await this.materialSale(
      item.quotation.companyId,
      item.materialId,
      dto.variationId !== undefined
        ? dto.variationId
        : item.materialVariationId,
      dto.quantity,
    );
    await this.prisma.quotationProduct.update({
      where: { id: itemId },
      data: {
        materialVariationId: sale.variation?.id ?? null,
        unitPrice: sale.unitPrice,
        quantity: dto.quantity,
        description: sale.description,
        totalValue: sale.totalValue,
        finalValue: calculateFinalValue(
          sale.totalValue,
          item.discount,
          item.discountType,
        ),
      },
    });
    // O acréscimo e as linhas entram por fora do desconto (ALT-25, ORC-5)
    if (item.addition || item.linesTotal) {
      await this.lines.refreshItem(itemId);
    }
    await this.recalculateQuotationTotalValue(item.quotationId);
    return this.itemView(itemId);
  }

  /**
   * A quantidade mínima do produto no item que entra (27/10/2026): o item
   * simples que chega valendo preço × medida, com a medida abaixo do mínimo,
   * passa a valer o mínimo (`minimumCharge`).
   */
  private applyMinimumCharge(
    data: AddItemDto,
    product: {
      minQuantity: number | null;
      items: { id: string; unitKind: string | null }[];
    },
  ) {
    if (data.items.length !== 1 || product.items.length !== 1) return;
    const [line] = data.items;
    const catalog = product.items.find((item) => item.id === line.id);
    const charged = minimumCharge({
      unitKind: line.unitKind || catalog?.unitKind || 'UNITY',
      unitCost: line.unitCost,
      measure: line,
      quantity: line.quantity,
      minQuantity: product.minQuantity,
      total: line.salePrice ?? line.totalValue,
    });
    if (charged === null) return;
    line.salePrice = charged;
    line.totalValue = charged;
    // O total do item, quando veio, era o mesmo valor sem o mínimo
    if (data.totalValue) {
      data.totalValue = charged;
      data.finalValue = calculateFinalValue(
        charged,
        data.discount ?? 0,
        data.discountType ?? 'VALUE',
      );
    }
  }

  /**
   * Returns the quotationId for a given quotation product ID.
   */
  async getQuotationIdByProductId(productId: string): Promise<string | null> {
    const product = await this.prisma.quotationProduct.findUnique({
      where: { id: productId },
      select: { quotationId: true },
    });
    return product?.quotationId || null;
  }

  /**
   * Adiciona um produto ao orçamento
   */
  /**
   * O fornecedor escolhido no item do produto terceirizado (12/11/2026):
   * precisa ser um dos do cadastro do produto. Indefinido não mexe; nulo
   * volta ao primeiro.
   */
  private async supplierFor(
    productId: string | null,
    supplierId: string | null | undefined,
  ): Promise<string | null | undefined> {
    if (supplierId === undefined || supplierId === null) return supplierId;
    const found = productId
      ? await this.prisma.product.count({
          where: {
            id: productId,
            isOutsourced: true,
            suppliers: { some: { id: supplierId } },
          },
        })
      : 0;
    if (!found) throw new BadRequestException(SUPPLIER_NOT_OF_PRODUCT);
    return supplierId;
  }

  private applyCompositionPrice(
    data: AddItemDto,
    catalog: { id: string; unitCost: number | null }[],
    price: { total: number; unitCost: number } | null,
  ) {
    if (!price || data.compositionPriced || data.items.length !== 1) return;
    const [line] = data.items;
    const stored = catalog.find((item) => item.id === line.id)?.unitCost;
    // Preço diferente do cadastro foi digitado: fica
    if (priceChanged(stored, line.unitCost)) return;
    line.unitCost = price.unitCost;
    line.salePrice = price.total;
    line.totalValue = price.total;
    data.totalValue = price.total;
    data.finalValue = calculateFinalValue(
      price.total,
      data.discount ?? 0,
      data.discountType ?? 'VALUE',
    );
  }

  async addProductToQuotation(quotationId: string, data: AddItemDto) {
    try {
      // Busca o orçamento e verifica se existe
      const quotation = await this.prisma.quotation.findUnique({
        where: { id: quotationId },
      });
      if (!quotation) {
        throw new NotFoundException('Orçamento não encontrado');
      }

      // O produto precisa ser da empresa do orçamento: antes, o de outra
      // empresa entrava, com nome, imagem e itens do catálogo dela
      const product = await this.prisma.product.findFirst({
        where: {
          id: data.productId,
          companyId: {
            in: [quotation.companyId, quotation.subCompanyId].filter(
              (companyId): companyId is string => !!companyId,
            ),
          },
        },
        include: { items: true },
      });
      if (!product) {
        throw new NotFoundException('Produto não encontrado');
      }
      // Produto inativo não entra no orçamento (PAD-7)
      if (!product.isActive) {
        throw new BadRequestException('Produto inativo não entra no orçamento');
      }
      // A variação vale para o produto de um item só, como a tela e o
      // cadastro tratam. O produto que tinha variação e ganhou mais itens
      // ficava sem como entrar no orçamento: a tela não oferece a escolha e
      // aqui ela era exigida (LITE part3, item 5, 28/10/2026)
      const variationId = await this.variationFor(
        product.id,
        data.variationId,
        (product.items?.length ?? 0) <= 1,
      );
      const composed = await this.compositionFor(
        product.companyId ?? quotation.companyId,
        product.id,
        variationId,
        data.quantity,
        // A tela não manda a cobrança nem a unidade de cada linha: vêm do
        // cadastro, para o vendido (3 m, 4 h) chegar à composição
        data.items.map((line) => ({
          ...line,
          productItemId: line.id,
          unitKind: product.items.find((row) => row.id === line.id)?.unitKind,
        })),
        data.composition,
      );
      // O produto que acompanha a composição (DC-14): quem não calculou o
      // preço dela (o rascunho da IA, a tela antiga) manda o do cadastro
      this.applyCompositionPrice(data, product.items, composed?.price ?? null);
      // Abaixo do mínimo, o item vale o mínimo, mesmo que a tela não mande
      this.applyMinimumCharge(data, product);
      // O que vai ser gravado é centavo inteiro
      wholeItemValues(data);
      // A locação no item (área 14): início, fim pelos dias do período
      const rental = await rentalItemData(
        this.prisma,
        product,
        variationId,
        data.rentalStart,
      );
      // O orçamento que já segura o bem (concluído ou aprovado) não ganha o
      // bem único num período já reservado: a conferência do concluir e do
      // aprovar não roda de novo
      await this.assertRentalPeriod(quotation, product, null, rental);

      // Usar o valor total calculado do frontend, ou calcular se não fornecido
      const totalValue =
        data.totalValue ||
        data.items.reduce((total, item) => {
          return total + (item.salePrice || 0);
        }, 0);

      // Cria o QuotationProduct com valores do frontend
      const quotationProduct = await this.prisma.quotationProduct.create({
        data: {
          quotationId,
          productId: product.id,
          quantity: data.quantity,
          description: data.description || undefined,
          technicalDescription:
            data.technicalDescription || product.technicalDescription,
          imageUrl: data.imageUrl || product.imageUrl,
          imageSize: data.imageSize || product.imageSize || DEFAULT_IMAGE_SIZE,
          totalValue: data.totalValue || totalValue,
          finalValue: data.finalValue || data.totalValue || totalValue,
          discount: data.discount || 0,
          discountType: data.discountType || 'VALUE',
          notes: data.notes || undefined,
          allowEditDescription: product.allowEditDescription,
          allowEditValues: product.allowEditValues,
          variationId,
          ...rental,
          // A sangria do item (gráfica rápida, 12/11/2026)
          ...(data.printSpec ? { printSpec: asJson(data.printSpec) } : {}),
          // O fornecedor do terceirizado nesta venda (12/11/2026)
          supplierId:
            (await this.supplierFor(product.id, data.supplierId)) ?? null,
          ...(composed
            ? {
                composition: asJson(composed.composition),
                // O retrato tem custo: tabela própria, fora das leituras
                snapshot: { create: { data: asJson(composed.snapshot) } },
              }
            : {}),
        },
      });

      // Cria os QuotationProductItems com valores calculados do frontend
      const quotationProductItems = data.items.map((item) => {
        const originalItem = product.items.find(
          (pItem) => pItem.id === item.id,
        );

        if (!originalItem) {
          throw new BadRequestException(
            `Item ${item.id} não encontrado no produto`,
          );
        }

        return {
          quotationProductId: quotationProduct.id,
          productItemId: originalItem.id,
          quotationId,
          productId: product.id,
          name: originalItem.name,
          unitKind: (item.unitKind || originalItem.unitKind || null) as any,
          width: item.width || 0,
          height: item.height || 0,
          length: item.length || 0,
          weight: item.weight || 0,
          volume: item.volume || 0,
          distance: item.distance || 0,
          duration: item.duration || 0,
          unitCost: item.unitCost || 0,
          salePrice: item.salePrice || 0,
          quantity:
            item.quantity || data.quantity * (item.originalQuantity || 1),
          originalQuantity: item.originalQuantity || item.quantity || 1,
          totalValue: item.totalValue || item.salePrice || 0,
        };
      });

      await this.prisma.quotationProductItem.createMany({
        data: quotationProductItems,
      });

      // Atualizar o valor total do orçamento sem recalcular os itens
      await this.recalculateQuotationTotalValue(quotationId);

      // Retorna o orçamento atualizado
      return this.prisma.quotation.findUnique({
        where: { id: quotationId },
        include: {
          quotationProduct: { include: { items: true } },
        },
      });
    } catch (error) {
      // A validação (4xx) volta para a tela; só a falha inesperada vai ao log
      if (!(error instanceof HttpException)) {
        this.logger.error('Error adding product to quotation:', error.stack);
      }
      throw error;
    }
  }

  /**
   * O bem único num orçamento que já segura o bem (Aguardando, aprovado ou
   * aguardando pagamento) confere o período antes de gravar (área 14). No
   * Digitação, a conferência é a do concluir e do aprovar.
   */
  private async assertRentalPeriod(
    quotation: { id: string; companyId: string; status: string },
    product: {
      id: string;
      name: string;
      structure: string;
      rentalSingle: boolean;
    },
    itemId: string | null,
    rental: { rentalStart: Date | null; rentalEnd: Date | null },
  ) {
    if (
      product.structure !== 'RENTAL' ||
      !product.rentalSingle ||
      !rental.rentalStart ||
      !rental.rentalEnd ||
      !RENTAL_HOLDING_STATUSES.includes(quotation.status)
    ) {
      return;
    }
    await assertPeriodFree(this.prisma, {
      companyId: quotation.companyId,
      quotationId: quotation.id,
      itemId,
      productId: product.id,
      productName: product.name,
      start: rental.rentalStart,
      end: rental.rentalEnd,
    });
  }

  /**
   * Atualiza um produto dentro do orçamento
   */
  async updateProductInQuotation(productId: string, data: UpdateItemDto) {
    try {
      const product = await this.prisma.quotationProduct.findUnique({
        where: { id: productId },
        include: {
          quotation: true,
          product: true,
          items: true,
          snapshot: { select: { quotationProductId: true } },
        },
      });

      if (!product) {
        throw new NotFoundException(`Produto não encontrado`);
      }

      // Os itens do corpo precisam ser deste produto do orçamento: antes,
      // o id de um item de outro orçamento (de outra empresa) era alterado
      const ownItemIds = new Set(product.items.map((item) => item.id));
      if (
        (data.items ?? []).some((item) => item.id && !ownItemIds.has(item.id))
      ) {
        throw new NotFoundException('Item não encontrado no produto.');
      }
      // O que vai ser gravado é centavo inteiro
      wholeItemValues(data);

      // A O.S. aprovada não se altera (GP-51, 23/11/2026): quantidade,
      // medida, valor e composição ficam como foram vendidos, senão a O.S. e
      // o Fluxo financeiro mostram valores diferentes para a mesma venda.
      // Observação, imagem e descrição continuam livres
      if (
        product.quotation.status === 'APPROVED' &&
        APPROVED_LOCKED_FIELDS.some(
          (field) => (data as Record<string, unknown>)[field] !== undefined,
        )
      ) {
        throw new BadRequestException(APPROVED_WITH_STOCK);
      }

      // O item sem produto do cadastro (material de venda direta, montado
      // na hora) não tem variação, composição escolhida nem as linhas de
      // medida do produto (Fase 4.4 e 4.5)
      const withoutProduct = !product.productId;
      if (
        withoutProduct &&
        (data.variationId !== undefined ||
          data.composition !== undefined ||
          (data.items ?? []).length > 0)
      ) {
        throw new BadRequestException(ITEM_WITHOUT_PRODUCT);
      }

      // Da aprovação em diante, com estoque, o retrato e as linhas ficam como
      // foram vendidos (ORC-10); sem estoque, a O.S. refaz a conta (PO, 14/10)
      const frozen =
        product.quotation.status === 'APPROVED' &&
        !(await this.lines.approvedEditable(product.quotation.companyId));

      const variationId =
        data.variationId !== undefined && !frozen
          ? await this.variationFor(product.productId, data.variationId, false)
          : product.variationId;

      // A locação é refeita quando muda o início ou a variação, que é o
      // período (área 14)
      const rental =
        product.product &&
        !frozen &&
        (data.rentalStart !== undefined ||
          (data.variationId !== undefined && product.rentalStart))
          ? await rentalItemData(
              this.prisma,
              product.product,
              variationId,
              data.rentalStart !== undefined
                ? data.rentalStart
                : product.rentalStart,
            )
          : null;
      if (rental && product.product) {
        await this.assertRentalPeriod(
          product.quotation,
          product.product,
          product.id,
          rental,
        );
      }

      // A composição escolhida é refeita com a medida nova: a venda ainda
      // não aconteceu (AB-4 vale depois)
      const measureChanged =
        data.quantity !== undefined ||
        (data.items ?? []).some(
          (item) =>
            item.width !== undefined ||
            item.height !== undefined ||
            item.quantity !== undefined,
        );
      const storedChoices = product.composition as SaleChoicesDto | null;
      const choices = data.composition ?? storedChoices ?? undefined;
      const refresh =
        !frozen &&
        !withoutProduct &&
        (data.composition !== undefined ||
          data.variationId !== undefined ||
          (measureChanged && !!(product.composition || product.snapshot)));
      let composed: Awaited<ReturnType<typeof this.compositionFor>> = null;
      if (refresh) {
        const current = product.items[0];
        const incoming = (data.items ?? []).find(
          (item) => !item.id || item.id === current?.id,
        );
        try {
          composed = await this.compositionFor(
            product.product.companyId ?? product.quotation.companyId,
            product.productId,
            variationId,
            data.quantity ?? product.quantity,
            // As linhas gravadas, com a primeira como a tela mandou
            (product.items.length ? product.items : [{}]).map(
              (line: ItemMeasureSource, index) =>
                index === 0
                  ? {
                      ...line,
                      width: incoming?.width ?? line.width,
                      height: incoming?.height ?? line.height,
                      length: incoming?.length ?? line.length,
                      volume: incoming?.volume ?? line.volume,
                      weight: incoming?.weight ?? line.weight,
                      distance: incoming?.distance ?? line.distance,
                      duration: incoming?.duration ?? line.duration,
                      quantity: incoming?.quantity ?? line.quantity,
                    }
                  : line,
            ),
            choices,
          );
        } catch (error) {
          // Só a escolha enviada agora recusa; a guardada que deixou de
          // valer (a composição mudou) mantém o retrato anterior
          if (data.composition !== undefined) throw error;
          this.logger.warn(
            `Retrato do item ${productId} não refeito: ${error.message}`,
          );
        }
      }

      // Atualiza o produto dentro do orçamento com valores do frontend
      const updatedQuotationProduct = await this.prisma.quotationProduct.update(
        {
          where: { id: productId },
          data: {
            ...(data.description !== undefined && {
              description: data.description,
            }),
            ...(data.imageUrl !== undefined && { imageUrl: data.imageUrl }),
            ...(data.imageSize !== undefined && { imageSize: data.imageSize }),
            ...(data.notes !== undefined && { notes: data.notes }),
            ...(data.discount !== undefined && { discount: data.discount }),
            ...(data.discountType && { discountType: data.discountType }),
            ...(data.technicalDescription !== undefined && {
              technicalDescription: data.technicalDescription,
            }),
            ...(data.quantity && {
              quantity: data.quantity,
            }),
            ...(data.totalValue !== undefined && {
              totalValue: data.totalValue,
            }),
            ...(data.finalValue !== undefined && {
              finalValue: data.finalValue,
            }),
            ...(data.addition !== undefined && { addition: data.addition }),
            ...(data.variationId !== undefined && !frozen && { variationId }),
            ...(rental ?? {}),
            // O fornecedor muda até a aprovação: depois a conta a pagar já
            // nasceu com ele
            ...(data.supplierId !== undefined &&
              product.quotation.status !== 'APPROVED' && {
                supplierId: await this.supplierFor(
                  product.productId,
                  data.supplierId,
                ),
              }),
            ...(data.printSpec !== undefined &&
              !frozen && {
                printSpec:
                  data.printSpec === null
                    ? Prisma.DbNull
                    : asJson(data.printSpec),
              }),
            ...(composed && {
              composition: asJson(composed.composition),
              snapshot: {
                upsert: {
                  create: { data: asJson(composed.snapshot) },
                  update: {
                    data: asJson(composed.snapshot),
                    computedAt: new Date(),
                  },
                },
              },
            }),
          },
        },
      );

      // Se apenas discount ou discountType foram atualizados (sem itens), recalcular finalValue
      if (
        (data.discount !== undefined || data.discountType !== undefined) &&
        !data.items &&
        !data.quantity
      ) {
        const currentProduct = await this.prisma.quotationProduct.findUnique({
          where: { id: productId },
        });

        if (currentProduct) {
          const currentTotalValue = currentProduct.totalValue || 0;
          const newFinalValue = calculateFinalValue(
            currentTotalValue,
            currentProduct.discount,
            currentProduct.discountType,
          );

          await this.prisma.quotationProduct.update({
            where: { id: productId },
            data: {
              finalValue: newFinalValue,
            },
          });
        }
      }

      // Processar itens: atualizar com valores calculados do frontend
      if (data.items) {
        for (const item of data.items) {
          if (item.id) {
            let calculatedTotalValue = item.totalValue;
            if (item.salePrice !== undefined) {
              calculatedTotalValue = item.salePrice;
            }
            // A quantidade mínima do produto vale também na edição: a
            // medida e o preço que não vieram são os gravados
            const stored = product.items.find((row) => row.id === item.id);
            const charged =
              stored && product.items.length === 1
                ? minimumCharge({
                    unitKind: stored.unitKind || 'UNITY',
                    unitCost: item.unitCost ?? stored.unitCost,
                    measure: {
                      width: item.width ?? stored.width,
                      height: item.height ?? stored.height,
                      length: item.length ?? stored.length,
                      volume: item.volume ?? stored.volume,
                      weight: item.weight ?? stored.weight,
                      distance: item.distance ?? stored.distance,
                      duration: item.duration ?? stored.duration,
                    },
                    quantity: item.quantity ?? stored.quantity,
                    minQuantity: product.product?.minQuantity,
                    total: calculatedTotalValue,
                  })
                : null;
            if (charged !== null) {
              calculatedTotalValue = charged;
              item.salePrice = charged;
            }

            await this.prisma.quotationProductItem.update({
              where: { id: item.id },
              data: {
                ...(item.quantity !== undefined && {
                  quantity: item.quantity,
                }),
                ...(item.originalQuantity !== undefined && {
                  originalQuantity: item.originalQuantity,
                }),
                ...(item.width !== undefined && { width: item.width }),
                ...(item.height !== undefined && { height: item.height }),
                ...(item.length !== undefined && { length: item.length }),
                ...(item.weight !== undefined && { weight: item.weight }),
                ...(item.volume !== undefined && { volume: item.volume }),
                ...(item.distance !== undefined && { distance: item.distance }),
                ...(item.duration !== undefined && { duration: item.duration }),
                ...(item.unitCost !== undefined && { unitCost: item.unitCost }),
                ...(item.salePrice !== undefined && {
                  salePrice: item.salePrice,
                }),
                totalValue:
                  calculatedTotalValue !== undefined
                    ? calculatedTotalValue
                    : item.totalValue,
              },
            });
          } else {
            // Criação de novo item no produto do orçamento
            // Busca o productItem original pelo índice ou cria com dados fornecidos
            const existingItemIds = product.items.map((i) => i.productItemId);
            const originalProductItems = (product as any).product?.items || [];
            // Encontra um item original que ainda não está vinculado
            const availableItem = originalProductItems.find(
              (oi: any) => !existingItemIds.includes(oi.id),
            );

            await this.prisma.quotationProductItem.create({
              data: {
                quotationProductId: productId,
                quotationId: product.quotationId,
                productId: product.productId,
                productItemId:
                  availableItem?.id || product.items[0]?.productItemId,
                name: availableItem?.name || '',
                unitKind: (item.unitKind || null) as any,
                width: item.width || 0,
                height: item.height || 0,
                length: item.length || 0,
                weight: item.weight || 0,
                volume: item.volume || 0,
                distance: item.distance || 0,
                duration: item.duration || 0,
                unitCost: item.unitCost || 0,
                salePrice: item.salePrice || 0,
                quantity: item.quantity || 1,
                originalQuantity: item.originalQuantity || item.quantity || 1,
                totalValue: item.totalValue || item.salePrice || 0,
              },
            });
          }
        }

        // Após atualizar os itens, recalcular totalValue e finalValue do produto
        const updatedItems = await this.prisma.quotationProductItem.findMany({
          where: { quotationProductId: productId },
        });

        const productTotalValue = wholeCents(
          updatedItems.reduce((acc, item) => acc + (item.totalValue || 0), 0),
        );

        const productFinalValue = calculateFinalValue(
          productTotalValue,
          product.discount,
          product.discountType,
        );

        await this.prisma.quotationProduct.update({
          where: { id: productId },
          data: {
            totalValue: productTotalValue,
            finalValue: productFinalValue,
          },
        });
      }

      // O item sem produto refaz o valor pela quantidade: o material pelo
      // preço por unidade da venda, o montado pela proporção
      if (data.quantity && withoutProduct) {
        const totalValue = product.unitPrice
          ? Math.round(product.unitPrice * data.quantity)
          : Math.round(
              ((product.totalValue || 0) / (product.quantity || 1)) *
                data.quantity,
            );
        await this.prisma.quotationProduct.update({
          where: { id: productId },
          data: {
            totalValue,
            finalValue: calculateFinalValue(
              totalValue,
              data.discount ?? product.discount,
              data.discountType ?? product.discountType,
            ),
          },
        });
      }

      // Se mudou a quantidade do produto, atualizar quantidade e totalValue dos itens proporcionalmente
      if (data.quantity && !data.items && !withoutProduct) {
        const items = await this.prisma.quotationProductItem.findMany({
          where: {
            quotationProductId: productId,
          },
        });
        for (const item of items) {
          const newQuantity = data.quantity * item.originalQuantity;
          const newTotalValue = wholeCents(item.salePrice * newQuantity);

          await this.prisma.quotationProductItem.update({
            where: { id: item.id },
            data: {
              quantity: newQuantity,
              totalValue: newTotalValue,
            },
          });
        }

        // Recalcular totalValue e finalValue do produto após atualizar os items
        const updatedItems = await this.prisma.quotationProductItem.findMany({
          where: { quotationProductId: productId },
        });

        const productTotalValue = wholeCents(
          updatedItems.reduce((acc, item) => acc + (item.totalValue || 0), 0),
        );

        const productFinalValue = calculateFinalValue(
          productTotalValue,
          product.discount,
          product.discountType,
        );

        await this.prisma.quotationProduct.update({
          where: { id: productId },
          data: {
            totalValue: productTotalValue,
            finalValue: productFinalValue,
          },
        });
      }

      // Medida nova: as linhas que acompanham a base são refeitas e as de
      // medida própria ficam (05/10/2026)
      const linesRecalculated =
        measureChanged && !frozen ? await this.lines.recalculate(productId) : 0;

      // O acréscimo e as linhas entram por fora do desconto (ALT-25, ORC-5).
      // Sem eles, o valor fica como as contas acima deixaram
      const addition = data.addition ?? product.addition;
      if (
        data.addition !== undefined ||
        addition ||
        product.linesTotal ||
        linesRecalculated
      ) {
        await this.lines.refreshItem(productId);
      }

      // Atualizar o valor total do orçamento sem recalcular os itens
      await this.recalculateQuotationTotalValue(product.quotationId);

      // As tarefas de produção acompanham a O.S. alterada (ELITE)
      await this.lines.afterItemChange(productId);

      // O retrato com custo nunca volta na resposta (ORC-7)
      return { ...updatedQuotationProduct, linesRecalculated };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error('Error updating product in quotation:', error.stack);
      throw new BadRequestException(
        'Falha ao atualizar produto no orçamento',
        error.message,
      );
    }
  }

  /**
   * Duplica um produto dentro do orçamento
   */
  async duplicateProductInQuotation(productId: string): Promise<any> {
    const originalQuotationProduct =
      await this.prisma.quotationProduct.findFirst({
        where: { id: productId },
        include: {
          quotation: true,
          items: true,
          snapshot: { select: { data: true } },
        },
      });

    if (!originalQuotationProduct) {
      throw new NotFoundException(
        `Produto com ID ${productId} não encontrado no orçamento`,
      );
    }

    const duplicatedQuotationProduct =
      await this.prisma.quotationProduct.create({
        data: {
          quotationId: originalQuotationProduct.quotationId,
          productId: originalQuotationProduct.productId,
          quantity: originalQuotationProduct.quantity,
          description: originalQuotationProduct.description,
          technicalDescription: originalQuotationProduct.technicalDescription,
          imageUrl: originalQuotationProduct.imageUrl,
          imageSize: originalQuotationProduct.imageSize,
          notes: originalQuotationProduct.notes,
          // A cópia nasce em centavos inteiros, mesmo quando o original foi
          // gravado com fração
          totalValue: wholeCentsOrSame(originalQuotationProduct.totalValue),
          finalValue: wholeCentsOrSame(originalQuotationProduct.finalValue),
          discount: originalQuotationProduct.discount,
          discountType: originalQuotationProduct.discountType,
          allowEditDescription: originalQuotationProduct.allowEditDescription,
          allowEditValues: originalQuotationProduct.allowEditValues,
          origin: originalQuotationProduct.origin,
          variationId: originalQuotationProduct.variationId,
          // O material de venda direta vai junto (ORG-1)
          materialId: originalQuotationProduct.materialId,
          materialVariationId: originalQuotationProduct.materialVariationId,
          // O item montado ganha uma cópia do rascunho (ORC-11)
          draftId:
            originalQuotationProduct.draftId && this.composed
              ? await this.composed.cloneDraft(
                  originalQuotationProduct.draftId,
                  originalQuotationProduct.quotationId,
                )
              : null,
          unitPrice: originalQuotationProduct.unitPrice,
          addition: originalQuotationProduct.addition,
          linesTotal: originalQuotationProduct.linesTotal,
          composition: originalQuotationProduct.composition ?? Prisma.DbNull,
          ...(originalQuotationProduct.snapshot && {
            snapshot: {
              create: {
                data: originalQuotationProduct.snapshot
                  .data as Prisma.InputJsonValue,
              },
            },
          }),
        },
      });

    const duplicatedItems = originalQuotationProduct.items.map((item) => ({
      quotationId: item.quotationId,
      productId: item.productId,
      quotationProductId: duplicatedQuotationProduct.id,
      productItemId: item.productItemId,
      name: item.name,
      unitKind: item.unitKind as any,
      width: item.width,
      height: item.height,
      length: item.length,
      weight: item.weight,
      volume: item.volume,
      distance: item.distance,
      duration: item.duration,
      unitCost: item.unitCost,
      salePrice: wholeCentsOrSame(item.salePrice),
      quantity: item.quantity,
      originalQuantity: item.originalQuantity,
      totalValue: wholeCentsOrSame(item.totalValue),
    }));

    await this.prisma.quotationProductItem.createMany({
      data: duplicatedItems,
    });
    // As linhas acrescentadas vão junto, como estavam (ORC-5)
    await copyItemLines(
      this.prisma,
      originalQuotationProduct.id,
      duplicatedQuotationProduct.id,
    );

    await this.recalculateQuotationTotalValue(
      originalQuotationProduct.quotationId,
    );

    return this.prisma.quotation.findUnique({
      where: { id: originalQuotationProduct.quotationId },
      include: {
        quotationProduct: { include: { items: true } },
      },
    });
  }

  /**
   * Remove um produto do orçamento
   */
  async removeProductFromQuotation(productId: string) {
    try {
      const quotationProduct = await this.prisma.quotationProduct.findUnique({
        where: { id: productId },
        include: {
          items: true,
        },
      });

      if (!quotationProduct) {
        throw new NotFoundException(
          `Produto ${productId} não encontrado no orçamento.`,
        );
      }

      const productItemIds = quotationProduct.items?.map((item) => item.id);

      if (productItemIds.length > 0) {
        await this.prisma.quotationProductItem.deleteMany({
          where: {
            id: {
              in: productItemIds,
            },
          },
        });
      }

      await this.prisma.quotationProduct.delete({
        where: { id: productId },
      });

      await this.recalculateQuotationTotalValue(quotationProduct.quotationId);
      return {
        message: 'Produto removido com sucesso do orçamento',
        deletedItems: productItemIds.length,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025') {
          throw new NotFoundException(
            `Produto no orçamento não encontrado. Talvez ele já tenha sido removido.`,
          );
        }
      }
      throw new BadRequestException(
        'Erro ao remover o produto do orçamento',
        error.message,
      );
    }
  }

  /**
   * Recalcula o valor total de um produto do orçamento
   */
  async recalculateQuotationProductsTotalValue(quotationProductId: string) {
    const quotationProduct = await this.prisma.quotationProduct.findFirst({
      where: { id: quotationProductId },
      include: {
        items: true,
      },
    });

    if (!quotationProduct) return;

    const totalValue = wholeCents(
      quotationProduct.items.reduce(
        (acc, item) => acc + (item.totalValue || 0),
        0,
      ),
    );

    const finalValue = itemFinalValue(
      totalValue,
      quotationProduct.discount,
      quotationProduct.discountType,
      quotationProduct.addition,
      quotationProduct.linesTotal,
    );

    await this.prisma.quotationProduct.update({
      where: { id: quotationProductId },
      data: {
        totalValue,
        finalValue,
      },
    });

    await this.recalculateQuotationTotalValue(quotationProduct.quotationId);
  }

  /**
   * Recalcula o valor total do orçamento
   */
  async recalculateQuotationTotalValue(quotationId: string) {
    await recalculateQuotationTotal(this.prisma, quotationId);
  }
}
