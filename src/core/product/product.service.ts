import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateProductDto } from './dto/create-product.dto';
import { PrismaService } from 'nestjs-prisma';
import { ProductFilterDTO } from './dto/filter.dto';
import { UpdateProductDto } from './dto/update-product.dto';

import { Prisma, ProductStructure } from '@prisma/client';

export const STRUCTURE_MISMATCH =
  'A estrutura e o terceirizado não combinam: o produto terceirizado tem a estrutura Terceirizado';
export const PRINT_STRUCTURE_LOCKED =
  'Este produto tem a impressão na composição. Tire a impressão na aba Composição antes de trocar o tipo.';
const PRINT_LINE = { formula: { in: ['PRINT_COLOR', 'PRINT_BLACK'] } };
/** O produto com linha de impressão na composição (dele ou de um processo). */
const WITH_PRINT_LINE = {
  assemblies: {
    some: {
      blocks: {
        some: {
          OR: [
            { lines: { some: PRINT_LINE } },
            { process: { lines: { some: PRINT_LINE } } },
          ],
        },
      },
    },
  },
} satisfies Prisma.ProductWhereInput;
export const OUTSOURCED_BLOCK_REQUIRED =
  'Informe o fornecedor e o custo do terceirizado';
export const UNIT_SECTOR_NOT_FOUND =
  'O setor da unidade de venda precisa ser um setor de produção ativo da empresa';

/**
 * Os itens de orçamento da empresa em que o produto já entrou, de qualquer
 * situação: com algum, o tipo dele trava. O PATCH e o "onde é usado"
 * (ProductCatalogService.usage) contam pelo mesmo filtro.
 */
export const soldItemsWhere = (
  companyId: string,
  productId: string,
): Prisma.QuotationProductWhereInput => ({
  productId,
  quotation: { companyId },
});
import { JsonArray } from '@prisma/client/runtime/library';
import * as fs from 'fs';
import * as fastCsv from 'fast-csv';
import { priceChanged } from '../assembly/composition-price';
import { ProductFiscalService } from '../fiscal/product-fiscal/product-fiscal.service';
import { buildProductListWhere } from './product-list-where.util';
import { assertBelongsToCompany } from 'src/shared/tenant/company-scope';
import { fixedSectors, parseStages, withFixedStages } from './production-flow';

const EXPORT_LIMIT = '10000';

/**
 * O Produto base do setor (ALT-8, pacote de 26/10/2026) vem antes dos outros
 * na lista. Não pelo nome: a collation do banco (en_US) ignora a pontuação ao
 * ordenar, e um "#" na frente sairia também no orçamento e na nota.
 */
export const BASE_PRODUCT_WHERE: Prisma.ProductWhereInput = {
  name: { startsWith: 'Produto base – ' },
};

// A locação que já entrou em orçamento não muda de tipo: o bem único deixaria
// de travar o período e a O.S. e o contrato perderiam as datas
export const RENTAL_STRUCTURE_LOCKED =
  'Esta locação já foi vendida e o tipo dela não muda. Para outro tipo, duplique o produto ou inative este e cadastre um novo';

export const PRODUCT_NOT_SAVED =
  'O produto não foi salvo. Confira os dados e tente de novo; se continuar, fale com o suporte';

@Injectable()
export class ProductService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly productFiscalService: ProductFiscalService,
  ) {}

  /**
   * O grupo, o setor e as etapas de produção (setores) vêm no corpo: precisam
   * ser da empresa (o grupo pode ser o padrão do sistema)
   */
  private async assertRefsOfCompany(
    companyId: string,
    refs: {
      categoryId?: string | null;
      sectorId?: string | null;
      productionStages?: { id?: string }[] | null;
      itemSectors?: (string | null | undefined)[];
    },
  ) {
    await assertBelongsToCompany(
      this.prisma.category,
      refs.categoryId,
      { OR: [{ companyId }, { isStandard: true }] },
      'Grupo não encontrado.',
    );
    await assertBelongsToCompany(
      this.prisma.companySector,
      [
        refs.sectorId,
        ...(Array.isArray(refs.productionStages)
          ? refs.productionStages.map((stage) => stage?.id)
          : []),
      ],
      { companyId },
      'Setor não encontrado.',
    );
    // O setor da etapa de cobrança vira ícone fixo do fluxo (§4.16): só o
    // setor de produção ativo da empresa, como os que a tela oferece (fora
    // Entrega e Cliente Retira, do sistema)
    await assertBelongsToCompany(
      this.prisma.companySector,
      refs.itemSectors,
      { companyId, isProductionStage: true, isSystem: false, isActive: true },
      UNIT_SECTOR_NOT_FOUND,
    );
  }

  /**
   * O bloco do produto terceirizado (T-5): fornecedor obrigatório (um ou
   * mais, da empresa) e custo do fornecedor por unidade; desligado, limpa
   * os dois. Sem o campo no corpo, não mexe.
   */
  private async outsourcedData(
    companyId: string | null | undefined,
    dto: {
      isOutsourced?: boolean;
      outsourcedCost?: number | null;
      supplierIds?: string[];
    },
    mode: 'create' | 'update',
  ) {
    if (dto.isOutsourced === undefined) return {};
    if (!dto.isOutsourced) {
      return {
        isOutsourced: false,
        outsourcedCost: null,
        ...(mode === 'update' ? { suppliers: { set: [] } } : {}),
      };
    }
    const ids = [...new Set(dto.supplierIds ?? [])];
    if (!ids.length) {
      throw new BadRequestException(
        'Informe pelo menos um fornecedor do terceirizado',
      );
    }
    if (!(Number(dto.outsourcedCost) > 0)) {
      throw new BadRequestException('Informe o custo do fornecedor');
    }
    const found = await this.prisma.supplier.count({
      where: { id: { in: ids }, ...(companyId ? { companyId } : {}) },
    });
    if (found !== ids.length) {
      throw new NotFoundException('Fornecedor não encontrado');
    }
    const refs = ids.map((id) => ({ id }));
    return {
      isOutsourced: true,
      outsourcedCost: Number(dto.outsourcedCost),
      suppliers: mode === 'create' ? { connect: refs } : { set: refs },
    };
  }

  /**
   * A estrutura do produto (18/11/2026) e o terceirizado, que passa a ser o
   * espelho dela (OUTSOURCED). A estrutura manda:
   * - OUTSOURCED com fornecedor ou custo no corpo confere como o terceirizado
   *   sempre conferiu; sem eles, reaproveita os guardados;
   * - as outras desligam o terceirizado sem apagar fornecedor e custo (a
   *   troca de estrutura guarda os dados do bloco que some);
   * - o corpo antigo, só com isOutsourced, leva a estrutura junto.
   */
  private async structureData(
    companyId: string | null | undefined,
    dto: {
      structure?: ProductStructure;
      isOutsourced?: boolean;
      outsourcedCost?: number | null;
      supplierIds?: string[];
    },
    mode: 'create' | 'update',
    current?: {
      structure: ProductStructure;
      outsourcedCost: number | null;
      suppliers: number;
    },
  ) {
    const { structure } = dto;
    if (
      structure !== undefined &&
      dto.isOutsourced !== undefined &&
      dto.isOutsourced !== (structure === 'OUTSOURCED')
    ) {
      throw new BadRequestException(STRUCTURE_MISMATCH);
    }
    if (structure === undefined) {
      const outsourced = await this.outsourcedData(companyId, dto, mode);
      if (dto.isOutsourced === undefined) return outsourced;
      const kept =
        current && current.structure !== 'OUTSOURCED'
          ? current.structure
          : 'STANDARD';
      return {
        ...outsourced,
        structure: dto.isOutsourced ? 'OUTSOURCED' : kept,
      } as const;
    }
    if (structure !== 'OUTSOURCED') {
      return { structure, isOutsourced: false };
    }
    const sendsBlock =
      dto.supplierIds !== undefined || dto.outsourcedCost !== undefined;
    if (sendsBlock || !current) {
      return {
        ...(await this.outsourcedData(
          companyId,
          { ...dto, isOutsourced: true },
          mode,
        )),
        structure,
      };
    }
    if (!current.suppliers || !(Number(current.outsourcedCost) > 0)) {
      throw new BadRequestException(OUTSOURCED_BLOCK_REQUIRED);
    }
    return { structure, isOutsourced: true };
  }

  async create(createProductDto: CreateProductDto) {
    await this.assertRefsOfCompany(createProductDto.companyId, {
      categoryId: createProductDto.categoryId,
      sectorId: createProductDto.sectorId,
      productionStages: createProductDto.productionStages as any,
      itemSectors: createProductDto.items?.map((item) => item.sectorId),
    });

    try {
      console.log(
        'Creating product with isService:',
        createProductDto.isService,
      );
      // Check if product code already exists
      const existingProduct = await this.prisma.product.findFirst({
        where: {
          code: createProductDto.code,
          companyId: createProductDto.companyId,
        },
      });

      if (existingProduct) {
        throw new BadRequestException('Código de produto já existe');
      }

      // Processar itens do produto
      const items =
        createProductDto.items?.map((item, index) => ({
          // A ordem do cadastro (Lista Lite 24/11, item 3)
          position: index,
          name: item.name,
          unitKind: item.unitKind,
          unitCost: item.unitCost,
          salePrice: item.salePrice,
          width: item.width,
          height: item.height,
          length: item.length,
          weight: item.weight,
          volume: item.volume,
          distance: item.distance,
          duration: item.duration,
          sectorId: item.sectorId || null,
        })) || [];

      // Os setores das etapas de cobrança são ícones fixos do fluxo (§4.16)
      const productionStages = withFixedStages(
        parseStages(createProductDto.productionStages || []),
        fixedSectors(items),
      );

      const outsourced = await this.structureData(
        createProductDto.companyId,
        createProductDto,
        'create',
      );
      // Criação do produto com tratamento para inserção condicional de itens
      const created = await this.prisma.product.create({
        data: {
          name: createProductDto.name,
          code: createProductDto.code,
          isActive: createProductDto.isActive,
          isStandard: createProductDto.isStandard,
          isService: createProductDto.isService,
          companyId: createProductDto.companyId || undefined,
          categoryId: createProductDto.categoryId || undefined,
          sectorId: createProductDto.sectorId || undefined,
          technicalDescription:
            createProductDto.technicalDescription || undefined,
          allowEditDescription: createProductDto.allowEditDescription,
          allowEditValues: createProductDto.allowEditValues,
          minQuantity: createProductDto.minQuantity ?? null,
          freePieceSize: createProductDto.freePieceSize ?? false,
          isComplement: createProductDto.isComplement ?? false,
          complementFollowsItem: createProductDto.complementFollowsItem ?? true,
          complementLengthBy: createProductDto.complementLengthBy ?? 'WIDTH',
          ...outsourced,
          imageUrl: createProductDto.imageUrl || undefined,
          imageSize: createProductDto.imageSize || undefined,
          items: {
            create: items,
          },
          productionStages: JSON.parse(JSON.stringify(productionStages)),
        },
      });

      // Auto-populate fiscal data with defaults for new products
      if (createProductDto.companyId) {
        try {
          await this.productFiscalService.getOrCreateWithDefaults(
            created.id,
            createProductDto.companyId,
          );
        } catch (error) {
          console.error(
            'Failed to auto-populate fiscal data for product:',
            error.message,
          );
          // Don't fail product creation if fiscal data auto-population fails
        }
      }

      return created;
    } catch (error) {
      console.error(error);
      throw new BadRequestException(error);
    }
  }

  async findAllQuantity(companyId: string) {
    const [activeCount, inactiveCount] = await Promise.all([
      this.prisma.product.count({
        where: { companyId, isActive: true, isComplement: false },
      }),
      this.prisma.product.count({
        where: { companyId, isActive: false, isComplement: false },
      }),
    ]);

    const total = activeCount + inactiveCount;

    return {
      ACTIVE: activeCount,
      INACTIVE: inactiveCount,
      TOTAL: total,
    };
  }
  async findAll(filter: ProductFilterDTO) {
    try {
      console.log('FindAll Product Filter:', JSON.stringify(filter));
      // Montagem do where extraída para função pura: a alteração de NCM em
      // massa com escopo "todos os produtos" precisa atingir exatamente o
      // mesmo conjunto que esta listagem mostra.
      const where = buildProductListWhere(filter);

      const list = (
        part: Prisma.ProductWhereInput,
        skip: number,
        take: number,
      ) =>
        take > 0
          ? this.prisma.product.findMany({
              where: part,
              select: {
                id: true,
                name: true,
                code: true,
                isActive: true,
                isOutsourced: true,
                structure: true,
                category: {
                  select: {
                    id: true,
                    name: true,
                    kind: true,
                  },
                },
                sector: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
                items: {
                  select: {
                    unitCost: true,
                    salePrice: true,
                    unitKind: true,
                  },
                },
                fiscalData: {
                  select: {
                    ncm: true,
                    cest: true,
                    // A busca de produtos da nota fiscal escolhe valor e unidade
                    // pela unidade comercial cadastrada.
                    commercialUnit: true,
                    cfopInState: true,
                    cfopOutState: true,
                    icmsCst: true,
                    pisCst: true,
                    cofinsCst: true,
                    codigoServico: true,
                    aliquotaIss: true,
                    discriminacao: true,
                  },
                },
                // A marca da composição na lista (CP-17)
                assemblies: {
                  where: { variationKey: '' },
                  select: {
                    status: true,
                    _count: { select: { blocks: true } },
                  },
                },
                _count: { select: { variations: true } },
                // As variações, para a lista poder mostrar cada uma sob o
                // produto (LITE part3, item 4, 28/10/2026)
                variations: {
                  select: { id: true, name: true, unitPrice: true },
                  orderBy: { position: 'asc' },
                },
              },
              take,
              skip,
              // A tela de produtos pede a ordem de cadastro (LITE part3,
              // item 4); quem não pede (seletores) segue por nome
              orderBy:
                filter.orderBy === 'createdAt'
                  ? [
                      {
                        createdAt:
                          filter.orderDirection === 'desc' ? 'desc' : 'asc',
                      },
                      { name: 'asc' },
                    ]
                  : { name: 'asc' },
            })
          : Promise.resolve([]);

      // A página começa pelos Produtos base que couberem nela; o resto é a
      // lista em ordem de nome, sem eles
      const bases = { AND: [where, BASE_PRODUCT_WHERE] };
      const others = { AND: [where, { NOT: BASE_PRODUCT_WHERE }] };
      const limit = +filter.limit;
      const skip = (+filter.page - 1) * limit;
      const [total, baseTotal] = await Promise.all([
        this.prisma.product.count({ where }),
        this.prisma.product.count({ where: bases }),
      ]);
      const baseTake = Math.max(0, Math.min(limit, baseTotal - skip));
      const [baseRows, otherRows] = await Promise.all([
        list(bases, skip, baseTake),
        list(others, Math.max(0, skip - baseTotal), limit - baseTake),
      ]);
      const products = [...baseRows, ...otherRows];

      // Mapear os produtos para calcular os totais de unitCost e salePrice
      const data = products.map((product) => {
        const {
          id,
          name,
          code,
          isActive,
          sector,
          category,
          items,
          fiscalData,
          assemblies,
          _count,
        } = product;
        const composition = assemblies[0];

        // Calculando os totais
        const unitCost = items.reduce(
          (sum, item) => sum + (item.unitCost || 0),
          0,
        );
        const salePrice = items.reduce(
          (sum, item) => sum + (item.salePrice || 0),
          0,
        );

        return {
          id,
          name,
          code,
          isActive,
          categoryId: category?.id || null,
          category: category || null,
          sectorId: sector?.id || null,
          sectorName: sector?.name || null,
          unitOfMeasureCode: 'UN',
          unitCost,
          salePrice,
          fiscalData: fiscalData || null,
          hasComposition: !!composition?._count.blocks,
          isOutsourced: product.isOutsourced,
          structure: product.structure,
          compositionStatus: composition?._count.blocks
            ? composition.status
            : null,
          hasVariations: _count.variations > 0,
          variations: (product.variations ?? []).map((variation) => ({
            id: variation.id,
            name: variation.name,
            unitPrice: variation.unitPrice,
          })),
          items: items.map((item) => ({
            unitCost: item.unitCost,
            salePrice: item.salePrice,
            unitKind: item.unitKind,
          })),
        };
      });

      return {
        total,
        lastPage: Math.ceil(total / +filter.limit),
        data,
      };
    } catch (error) {
      console.error(error.message);
      throw error;
    }
  }

  async findAllForExport(filter: ProductFilterDTO) {
    const result = await this.findAll({
      ...filter,
      page: '1',
      limit: EXPORT_LIMIT,
    });

    return {
      total: result.total,
      exportLimit: Number(EXPORT_LIMIT),
      data: result.data,
    };
  }

  async findOne(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        // Na ordem em que foram cadastradas (Lista Lite 24/11, item 3): por
        // nome, a segunda unidade de venda vinha antes da primeira
        items: {
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
        },
        // Em ordem de nome: o primeiro é o fornecedor que recebe a despesa do
        // terceirizado quando o item não escolhe outro (T-3, patch 39)
        suppliers: {
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        },
      },
    });

    if (!product) {
      throw new NotFoundException('Produto não encontrado.');
    }

    const productionStages = product.productionStages as JsonArray | null;

    if (productionStages !== null && !Array.isArray(productionStages)) {
      throw new Error('Invalid data for productionStages');
    }

    // Se productionStages for null ou não for um array válido, inicializar como array vazio
    const validProductionStages = Array.isArray(productionStages)
      ? productionStages
      : [];

    // Só os setores da empresa do produto: sem o filtro, as etapas do
    // formulário traziam os setores de produção de todas as empresas
    const allSectors = await this.prisma.companySector.findMany({
      where: {
        companyId: product.companyId,
        isProductionStage: true,
        isSystem: false,
      },
      select: {
        id: true,
        name: true,
        icon: true,
        color: true,
        isActive: true,
      },
    });

    // Filtra apenas setores ativos
    const activeSectors = allSectors.filter((sector) => sector.isActive);

    const existingSectorIds = validProductionStages
      .filter((stage) => (stage as { id: string; isActive: boolean }).isActive)
      .map((stage: { id: string; isActive: boolean }) => ({
        id: stage.id,
        isActive: stage.isActive,
      }));

    const newSectors = activeSectors.filter(
      (sector) => !existingSectorIds.some((stage) => stage.id === sector.id),
    );

    const existingProductionStagesWithDetails = await Promise.all(
      existingSectorIds.map(async (stage) => {
        const sector = activeSectors.find((s) => s.id === stage.id);
        return sector
          ? {
              id: stage.id,
              isActive: stage.isActive,
              ...sector,
            }
          : null;
      }),
    );

    // Remove qualquer entrada nula
    const validExistingProductionStages =
      existingProductionStagesWithDetails.filter(Boolean);

    const newProductionStages = newSectors.map((sector) => ({
      id: sector.id,
      isActive: false,
      name: sector.name,
      icon: sector.icon,
    }));

    const productionStagesWithDetails = [
      ...validExistingProductionStages,
      ...newProductionStages,
    ];

    // A situação da composição padrão (18/11/2026): com ela aprovada, a
    // contagem de folhas vem da composição e o cadastro esconde o cartão
    // "Impressão" do produto
    const composition = await this.prisma.productAssembly.findFirst({
      where: { productId: id, variationKey: '' },
      select: { status: true, _count: { select: { blocks: true } } },
    });

    return {
      ...product,
      productionStages: productionStagesWithDetails,
      compositionStatus: composition?._count.blocks ? composition.status : null,
    };
  }

  /**
   * O tipo de vários produtos de uma vez (27/11/2026). Só os da empresa; o
   * terceirizado fica como está, porque o tipo dele carrega fornecedor e
   * custo. O que o tipo antigo tinha continua guardado.
   */
  async bulkStructure(
    companyId: string,
    dto: { productIds: string[]; structure: 'STANDARD' | 'SHEET' },
  ) {
    // Só entre Padrão e Gráfica: a locação, o offset e o terceirizado
    // carregam o que o tipo em lote não preenche (a locação vendida, o
    // fornecedor e o custo)
    const result = await this.prisma.product.updateMany({
      where: {
        id: { in: dto.productIds },
        companyId,
        structure: { in: ['STANDARD', 'SHEET'], not: dto.structure },
        // O impresso com a impressão na composição continua Gráfica
        ...(dto.structure === 'STANDARD' ? { NOT: WITH_PRINT_LINE } : {}),
      },
      data: { structure: dto.structure },
    });
    return { updated: result.count, requested: dto.productIds.length };
  }

  async update(id: string, updateProductDto: UpdateProductDto) {
    const owner = await this.prisma.product.findUnique({
      where: { id },
      select: {
        companyId: true,
        categoryId: true,
        sectorId: true,
        productionStages: true,
        items: { select: { sectorId: true } },
      },
    });
    // Sem o produto, o fluxo abaixo responde o 404
    if (owner) {
      // Confere só o que muda (Lista Lite 19/11, item 5): o setor, o grupo e
      // as etapas que o produto já tinha passam, mesmo de um cadastro antigo
      // de setores; só o id novo precisa ser da empresa. Antes, editar e
      // salvar sem mexer no setor dava "Setor não encontrado"
      const savedStages = new Set(
        (Array.isArray(owner.productionStages)
          ? (owner.productionStages as { id?: string }[])
          : []
        ).map((stage) => stage?.id),
      );
      const stages = updateProductDto.productionStages as
        | { id?: string }[]
        | null
        | undefined;
      await this.assertRefsOfCompany(owner.companyId, {
        categoryId:
          updateProductDto.categoryId === owner.categoryId
            ? undefined
            : updateProductDto.categoryId,
        sectorId:
          updateProductDto.sectorId === owner.sectorId
            ? undefined
            : updateProductDto.sectorId,
        productionStages: Array.isArray(stages)
          ? stages.filter((stage) => !savedStages.has(stage?.id))
          : stages,
        itemSectors: updateProductDto.items
          ?.map((item) => item.sectorId)
          .filter(
            (id) => id && !owner.items.some((item) => item.sectorId === id),
          ),
      });
    }

    try {
      console.log(
        'Updating product',
        id,
        'isService:',
        updateProductDto.isService,
      );
      const product = await this.prisma.product.findUnique({
        where: { id },
        include: { items: true, _count: { select: { suppliers: true } } },
      });

      if (!product) {
        throw new BadRequestException('Produto não encontrado.');
      }

      // Check if the new code already exists for another product
      if (updateProductDto.code && updateProductDto.code !== product.code) {
        const existingProduct = await this.prisma.product.findFirst({
          where: {
            code: updateProductDto.code,
            companyId: updateProductDto.companyId || product.companyId,
            id: { not: id }, // Exclude current product
          },
        });

        if (existingProduct) {
          throw new BadRequestException('Produto com este código já existe');
        }
      }

      const outsourced = await this.structureData(
        product.companyId,
        updateProductDto,
        'update',
        {
          structure: product.structure,
          outsourcedCost: product.outsourcedCost,
          suppliers: product._count?.suppliers ?? 0,
        },
      );
      // O tipo troca a qualquer momento, mesmo depois de vendido (Maicol,
      // 27/11/2026): o orçamento antigo guarda o retrato da venda, e o que o
      // tipo antigo tinha fica guardado. A locação vendida é a exceção: a
      // reserva do bem, a O.S. e o contrato leem o tipo atual
      const nextStructure = (outsourced as { structure?: ProductStructure })
        .structure;
      if (
        product.structure === 'RENTAL' &&
        nextStructure &&
        nextStructure !== 'RENTAL' &&
        (await this.prisma.quotationProduct.count({
          where: { productId: id, rentalStart: { not: null } },
        })) > 0
      ) {
        throw new BadRequestException(RENTAL_STRUCTURE_LOCKED);
      }
      // Só o tipo Gráfica tem impressão (19/12/2026): com a impressão na
      // composição, o tipo só troca depois de ela sair
      if (
        product.structure === 'SHEET' &&
        nextStructure &&
        nextStructure !== 'SHEET' &&
        (await this.prisma.product.count({
          where: { id, ...WITH_PRINT_LINE },
        })) > 0
      ) {
        throw new BadRequestException(PRINT_STRUCTURE_LOCKED);
      }
      const items = updateProductDto.items?.map((item, index) => ({
        id: item.id,
        // A ordem em que vêm na tela é a ordem do cadastro (item 3, 24/11)
        position: index,
        name: item.name,
        unitKind: item.unitKind,
        unitCost: item.unitCost,
        salePrice: item.salePrice,
        width: item.width,
        height: item.height,
        length: item.length,
        weight: item.weight,
        volume: item.volume,
        distance: item.distance,
        duration: item.duration,
        // Sem o campo no corpo, o setor da unidade fica como está
        ...(item.sectorId !== undefined && { sectorId: item.sectorId || null }),
      }));

      // O preço informado no cadastro volta a ser tabelado (DC-14,
      // 29/12/2026), e com mais de uma cobrança cada linha tem o preço dela
      const fixedPrice =
        product.priceFromComposition &&
        (updateProductDto.priceFromComposition === false ||
          (items?.length ?? 0) > 1 ||
          !!items?.some((item) => {
            const stored = product.items.find((row) => row.id === item.id);
            return (
              !!stored &&
              item.unitCost !== undefined &&
              priceChanged(stored.unitCost, item.unitCost)
            );
          }));

      // O fluxo com os fixos garantidos (§4.16): muda quando mudam as
      // unidades ou a sequência; os fixos que faltam entram no fim
      const nextStages =
        updateProductDto.items ||
        updateProductDto.productionStages !== undefined
          ? withFixedStages(
              parseStages(
                updateProductDto.productionStages !== undefined
                  ? updateProductDto.productionStages || []
                  : product.productionStages,
              ),
              fixedSectors(
                updateProductDto.items
                  ? updateProductDto.items.map((item) => ({
                      sectorId:
                        item.sectorId !== undefined
                          ? item.sectorId
                          : product.items.find((row) => row.id === item.id)
                              ?.sectorId,
                    }))
                  : product.items,
              ),
            )
          : undefined;

      const itemsWithId = items?.filter((item) => item.id);
      const itemsWithoutId = items?.filter((item) => !item.id);

      // Identificar IDs dos itens presentes no banco e não enviados no body.
      // Sem `items` no corpo, a edição é parcial (descritivo, permissões, o
      // "Salvar no produto" da nota): nenhum item sai. Antes, o PATCH sem a
      // lista apagava todos os itens e as referências deles nos itens de
      // orçamento, junto com as composições das O.S.
      const existingItemIds = product.items.map((item) => item.id);
      const incomingItemIds = itemsWithId?.map((item) => item.id) || [];
      const itemsToRemove = updateProductDto.items
        ? existingItemIds.filter((id) => !incomingItemIds.includes(id))
        : [];

      // Remover itens que não foram enviados no body
      if (itemsToRemove.length > 0) {
        // Primeiro, remover referências em quotation_product_items
        await this.prisma.quotationProductItem.deleteMany({
          where: {
            productItemId: { in: itemsToRemove },
          },
        });

        // Depois, remover os product items
        await this.prisma.productItem.deleteMany({
          where: {
            id: { in: itemsToRemove },
          },
        });
      }

      // O processo que a venda oferece e o cadastro dele são a mesma coisa
      // (Maicol, 29/12/2026): o nome muda nos dois
      if (updateProductDto.name !== undefined) {
        await this.prisma.process.updateMany({
          where: { complementProductId: id },
          data: { name: updateProductDto.name },
        });
      }

      return await this.prisma.product.update({
        where: { id },
        data: {
          ...(updateProductDto.name !== undefined && {
            name: updateProductDto.name,
          }),
          ...(updateProductDto.code !== undefined && {
            code: updateProductDto.code,
          }),
          ...(updateProductDto.isActive !== undefined && {
            isActive: updateProductDto.isActive,
          }),
          ...(updateProductDto.isService !== undefined && {
            isService: updateProductDto.isService,
          }),
          ...(updateProductDto.imageUrl !== undefined && {
            imageUrl: updateProductDto.imageUrl,
          }),
          ...(updateProductDto.imageSize !== undefined && {
            imageSize: updateProductDto.imageSize,
          }),
          ...(updateProductDto.isStandard !== undefined && {
            isStandard: updateProductDto.isStandard,
          }),
          ...(updateProductDto.companyId !== undefined && {
            companyId: updateProductDto.companyId || undefined,
          }),
          ...(updateProductDto.categoryId !== undefined && {
            categoryId: updateProductDto.categoryId || undefined,
          }),
          ...(updateProductDto.sectorId !== undefined && {
            sectorId: updateProductDto.sectorId || undefined,
          }),
          ...(updateProductDto.status !== undefined && {
            status: updateProductDto.status,
          }),
          // Descritivo apagado na tela chega como '' e precisa gravar null:
          // com `|| undefined` o Prisma não mexia e o texto antigo voltava.
          ...(updateProductDto.technicalDescription !== undefined && {
            technicalDescription: updateProductDto.technicalDescription?.trim()
              ? updateProductDto.technicalDescription
              : null,
          }),
          ...(updateProductDto.allowEditDescription !== undefined && {
            allowEditDescription: updateProductDto.allowEditDescription,
          }),
          ...(updateProductDto.allowEditValues !== undefined && {
            allowEditValues: updateProductDto.allowEditValues,
          }),
          // O terceirizado vale por si: dentro do bloco acima, só gravava
          // quando o corpo trazia também o allowEditValues
          ...outsourced,
          ...(updateProductDto.minQuantity !== undefined && {
            minQuantity: updateProductDto.minQuantity,
          }),
          ...(fixedPrice && { priceFromComposition: false }),
          ...(updateProductDto.freePieceSize !== undefined && {
            freePieceSize: updateProductDto.freePieceSize,
          }),
          ...(updateProductDto.complementFollowsItem !== undefined && {
            complementFollowsItem: updateProductDto.complementFollowsItem,
          }),
          ...(updateProductDto.complementLengthBy !== undefined && {
            complementLengthBy: updateProductDto.complementLengthBy,
          }),
          // Corpo sem `items` não mexe nos itens
          ...(items && {
            items: {
              // O item que já é do produto só atualiza. No `upsert` o banco
              // exige o nome para o caso de criar, e o corpo sem ele (o valor
              // de venda gravado pela composição) era sempre recusado
              update: itemsWithId
                ?.filter((item) => existingItemIds.includes(item.id))
                .map((item) => ({ where: { id: item.id }, data: item })),
              upsert: itemsWithId
                ?.filter((item) => !existingItemIds.includes(item.id))
                .map((item) => ({
                  where: { id: item.id },
                  create: item,
                  update: item,
                })),
              create: itemsWithoutId?.map((item) => ({ ...item })),
            },
          }),
          // Sem `productionStages` nem `items` no corpo, as etapas ficam
          // como estão (o "Salvar no produto" da nota manda só os itens: as
          // etapas gravadas ficam, com os fixos das unidades)
          ...(nextStages !== undefined && {
            productionStages: JSON.parse(JSON.stringify(nextStages)),
          }),
        },
      });
    } catch (error) {
      console.log(error);
      // O erro do banco não tem texto para a pessoa: a tela mostrava "Erro
      // desconhecido"
      if (!(error instanceof HttpException)) {
        throw new BadRequestException(PRODUCT_NOT_SAVED);
      }
      throw new BadRequestException(error);
    }
  }

  async toggleStatus(id: string, isActive: boolean) {
    try {
      const product = await this.prisma.product.findUnique({
        where: { id },
        include: {
          sector: true,
        },
      });

      if (!product) {
        throw new NotFoundException('Produto não encontrado.');
      }

      // Se está tentando ativar o produto, validar se o setor está ativo
      if (isActive && product.sectorId) {
        if (!product.sector) {
          throw new BadRequestException('Setor do produto não encontrado');
        }

        if (!product.sector.isActive) {
          throw new BadRequestException(
            'Não é possível ativar o produto porque o setor está inativo',
          );
        }
      }

      return this.prisma.product.update({
        where: { id },
        data: {
          isActive: isActive,
        },
      });
    } catch (error) {
      throw new BadRequestException(error);
    }
  }

  async remove(id: string) {
    try {
      const product = await this.prisma.product.findUnique({
        where: { id },
      });

      if (!product) {
        throw new BadRequestException('Produto não encontrado.');
      }
      return this.prisma.product.update({
        where: { id },
        data: {
          isActive: false,
        },
      });
    } catch (error) {
      throw new BadRequestException(error);
    }
  }

  async removeItem(id: string) {
    try {
      return this.prisma.productItem.delete({
        where: { id },
      });
    } catch (error) {
      throw new BadRequestException(error);
    }
  }

  async createProductsFromCsv(filePath: string, companyId: string) {
    const products: any[] = [];
    const processedCategories = new Set<string>();
    const productCodes = new Map<string, number>();

    // Removido: não precisamos mais buscar unidades de medida padrão

    // Mapeamento de unidades de medida
    const unitMapping: { [key: string]: string } = {
      M2: 'M²',
      M: 'MT',
      LT: 'LT',
      UN: 'UN',
      KG: 'KG',
      KM: 'KM',
      HH: 'HH',
      ML: 'ML',
      GR: 'GR',
      CM: 'CM',
      MM: 'MM',
      MG: 'MG',
    };

    return new Promise<void>((resolve, reject) => {
      const fd = fs.openSync(filePath, 'r');
      const buffer = Buffer.alloc(1024);
      const bytesRead = fs.readSync(fd, buffer, 0, 1024, 0);
      fs.closeSync(fd);

      const firstChunk = buffer.toString('utf-8', 0, bytesRead);
      const headLine = firstChunk.split('\n')[0] || '';
      const commaCount = (headLine.match(/,/g) || []).length;
      const semicolonCount = (headLine.match(/;/g) || []).length;
      const delimiter = semicolonCount > commaCount ? ';' : ',';

      // Coleta todas as linhas antes de processar para evitar race condition.
      // O handler .on('data', async ...) do fast-csv NÃO aguarda a Promise de
      // cada linha, processando tudo em paralelo e causando itens de produtos
      // diferentes serem associados ao mesmo produto.
      const rows: any[] = [];

      fs.createReadStream(filePath)
        .pipe(
          fastCsv.parse({
            headers: [
              'idproduto',
              'fkidsetor',
              'fkidcategoria',
              'fkiditemconfnfe',
              'fkidsubcategoria',
              'fkidtipocalculo',
              'fkidservico_1',
              'fkidalbum',
              'tipo_producao',
              'tipo_produto',
              'tipo_locacao',
              'controlar_estoque',
              'nome',
              'cod',
              'descricao',
              'volume_de_venda_media_mes',
              'fkidstatus',
              'disponivel_venda_unitaria',
              'idcategoria',
              'categoria',
              'fkidcategoria_parent',
              'fkidstatus_categoria',
              'idsetor',
              'setor',
              'icone_setor',
              'carga_producao',
              'perc_rateio_indireto',
              'custo_rateio',
              'custo_direto_total',
              'custo_total',
              'permite_rateio',
              'rateio_perc_serv',
              'rateio_valor_serv',
              'rateio_perc_mat',
              'rateio_valor_mat',
              'fkidtiposervico',
              'fkidservico_2',
              'fixed',
              'opcional',
              'actived',
              'setor_fkidcentrodecusto',
              'ordem_ico_venda',
              'idservico',
              'fkidsetor_2',
              'fkidcategoria_2',
              'fkidtipocalculo_2',
              'tipo',
              'servico',
              'descricao_2',
              'media_venda_mes',
              'def_custo_by_sys',
              'custo',
              'perc_tributacao',
              'perc_despesas_gerais',
              'perc_comissao',
              'perc_lucro',
              'mrkp',
              'valor',
              'valor_sugerido',
              'servfkidstatus',
              'is_valor_fixo',
              'human_edit',
              'ser_un_comercial',
              'iduncom',
              'uncom',
              'unidadecomercial',
              'input_icon',
              'input_mask',
            ],
            delimiter,
            trim: true,
            skipRows: 1,
          }),
        )
        // Coleta linhas de forma síncrona — sem async aqui para evitar race condition
        .on('data', (row) => {
          rows.push(row);
        })
        .on('error', (error) => {
          console.error('Erro ao processar CSV:', error);
          reject(error);
        })
        .on('end', () => {
          // Processa cada linha SEQUENCIALMENTE após coletar todas
          (async () => {
            try {
              for (const row of rows) {
                let categoryId = null;
                console.log('Processando linha com categoria:', row.categoria);

                if (row.categoria) {
                  console.log(
                    'Categoria existe, verificando se já foi processada:',
                    processedCategories.has(row.categoria),
                  );

                  if (!processedCategories.has(row.categoria)) {
                    processedCategories.add(row.categoria);
                    console.log('Categoria adicionada ao Set:', row.categoria);

                    const category = await this.prisma.$transaction(
                      async (prisma) => {
                        let existingCategory = await prisma.category.findFirst({
                          where: {
                            name: row.categoria,
                            companyId,
                            kind: 'PRODUCT',
                          },
                        });

                        if (!existingCategory) {
                          console.log('Criando nova categoria:', row.categoria);
                          existingCategory = await prisma.category.create({
                            data: {
                              name: row.categoria,
                              companyId,
                              kind: 'PRODUCT',
                              isActive: true,
                            },
                          });
                        } else {
                          console.log('Categoria já existe:', row.categoria);
                        }
                        return existingCategory;
                      },
                    );
                    categoryId = category.id;
                  } else {
                    console.log(
                      'Categoria já processada anteriormente:',
                      row.categoria,
                    );
                    const existingCategory =
                      await this.prisma.category.findFirst({
                        where: {
                          name: row.categoria,
                          companyId,
                          kind: 'PRODUCT',
                        },
                      });
                    if (existingCategory) {
                      categoryId = existingCategory.id;
                    }
                  }
                } else {
                  console.log('Linha sem categoria definida');
                }

                console.log('categoryId final:', categoryId);

                // Verificar código duplicado (seguro pois é sequencial)
                let productCode = row.cod;
                if (productCodes.has(productCode)) {
                  const count = productCodes.get(productCode) + 1;
                  productCodes.set(productCode, count);
                  productCode = `${productCode}${count}`;
                } else {
                  productCodes.set(productCode, 0);
                }

                // Buscar setor
                let sectorId = null;
                if (row.setor) {
                  const sector = await this.prisma.companySector.findFirst({
                    where: { name: row.setor, companyId },
                  });
                  if (sector) sectorId = sector.id;
                }

                // Criar produto
                const product = await this.prisma.product.create({
                  data: {
                    name: row.nome,
                    code: productCode,
                    status: 'ACTIVE',
                    isActive: true,
                    companyId,
                    categoryId,
                    sectorId,
                  },
                });

                // Criar item do produto
                if (row.servico) {
                  const unitCode = unitMapping[row.uncom] || row.uncom;
                  let unitKind = null;
                  const measures: any = {};

                  switch (unitCode) {
                    case 'M²':
                      unitKind = 'AREA';
                      measures.width = 1;
                      measures.length = 1;
                      break;
                    case 'MT':
                    case 'CM':
                    case 'MM':
                      unitKind = 'LENGTH';
                      measures.height = 1;
                      break;
                    case 'UN':
                      unitKind = 'UNITY';
                      break;
                    case 'KG':
                    case 'GR':
                    case 'MG':
                      unitKind = 'WEIGHT';
                      measures.weight = 1;
                      break;
                    case 'KM':
                      unitKind = 'DISTANCE';
                      measures.distance = 1;
                      break;
                    case 'HH':
                      unitKind = 'DURATION';
                      measures.duration = 1;
                      break;
                    case 'LT':
                    case 'ML':
                      unitKind = 'CAPACITY';
                      measures.volume = 1;
                      break;
                  }

                  if (unitKind) {
                    await this.prisma.productItem.create({
                      data: {
                        name: row.servico,
                        productId: product.id,
                        unitKind: unitKind,
                        unitCost: parseFloat(row.custo) || 0,
                        salePrice: parseFloat(row.valor) || 0,
                        ...measures,
                      },
                    });
                  }
                }

                products.push(product);
              }

              console.log(
                `Importação concluída. ${products.length} produtos importados.`,
              );
              resolve();
            } catch (error) {
              console.error('Erro ao processar linha do CSV:', error);
              reject(error);
            }
          })();
        });
    });
  }
}
