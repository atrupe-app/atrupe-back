import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { DigitalMachineDto, PieceSizeDto } from './digital.dto';
import {
  DigitalPrinter,
  TABLE_COLOR_CODES,
  colorsOf,
  materialIdOf,
  parseDigitalPrinter,
} from './digital';
import { parseGroupRef } from '../asset/group-cost';

const ASSET_NOT_FOUND = 'Patrimônio não encontrado';
const PRINT_FORMULAS = ['PRINT_COLOR', 'PRINT_BLACK'];

/**
 * A impressora digital da gráfica rápida no PRO (18/12/2026): a configuração
 * no patrimônio e o que o produto que imprime nela pode oferecer.
 */
@Injectable()
export class DigitalPrintService {
  constructor(private readonly prisma: PrismaService) {}

  /** As máquinas da empresa, com as configurações e a impressora de cada uma. */
  async machines(companyId: string) {
    const assets = await this.prisma.asset.findMany({
      where: { companyId, active: true, kind: 'MACHINES' },
      select: {
        id: true,
        name: true,
        digitalPrint: true,
        setups: {
          select: { id: true, name: true },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { name: 'asc' },
    });
    return {
      data: assets.map((asset) => ({
        id: asset.id,
        name: asset.name,
        setups: asset.setups,
        digital: parseDigitalPrinter(asset.digitalPrint),
      })),
    };
  }

  /** Grava (ou tira, com nulo) a impressora digital do patrimônio. */
  async saveMachine(
    companyId: string,
    assetId: string,
    dto: DigitalMachineDto | null,
  ) {
    const asset = await this.prisma.asset.findFirst({
      where: { id: assetId, companyId, kind: 'MACHINES' },
      select: { id: true, setups: { select: { id: true } } },
    });
    if (!asset) throw new NotFoundException(ASSET_NOT_FOUND);

    if (dto) {
      const setupIds = new Set(asset.setups.map((setup) => setup.id));
      const chosen = [dto.colorSetupId, dto.blackSetupId].filter(
        (id): id is string => !!id,
      );
      if (!chosen.length) {
        throw new BadRequestException(
          'Escolha qual configuração é o print colorido ou o print preto. As configurações ficam na aba Configurações produtivas.',
        );
      }
      if (chosen.some((id) => !setupIds.has(id))) {
        throw new BadRequestException(
          'A configuração escolhida não é deste patrimônio',
        );
      }
    }

    await this.prisma.asset.update({
      where: { id: assetId },
      data: {
        digitalPrint: dto
          ? ({
              colorSetupId: dto.colorSetupId ?? null,
              blackSetupId: dto.blackSetupId ?? null,
            } as Prisma.InputJsonValue)
          : Prisma.DbNull,
      },
    });
    return this.machines(companyId);
  }

  /**
   * O tamanho final da peça do impresso (19/12/2026): fica na unidade de
   * venda principal do produto, de onde a composição já lê a medida padrão.
   * Os dois em branco: a peça é a folha inteira.
   */
  async savePieceSize(companyId: string, productId: string, dto: PieceSizeDto) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: {
        structure: true,
        items: { orderBy: { name: 'asc' }, take: 1, select: { id: true } },
      },
    });
    if (!product) throw new NotFoundException('Produto não encontrado');
    if (product.structure !== 'SHEET') {
      throw new BadRequestException(
        'O tamanho final é do Produto de gráfica',
      );
    }
    const width = dto.width ?? null;
    const height = dto.height ?? null;
    if ((width === null) !== (height === null)) {
      throw new BadRequestException(
        'Informe a largura e a altura, ou deixe as duas em branco',
      );
    }
    const item = product.items[0];
    if (!item) {
      throw new BadRequestException(
        'O produto está sem unidade de venda. Salve o cadastro do produto antes.',
      );
    }
    await this.prisma.productItem.update({
      where: { id: item.id },
      data: { width, height },
    });
    return this.forProduct(companyId, productId);
  }

  /** As linhas da composição padrão: as do produto e as do processo. */
  private linesOf(companyId: string, productId: string, formulas: string[]) {
    return this.prisma.assemblyLine.findMany({
      where: {
        formula: { in: formulas },
        OR: [
          {
            block: {
              assembly: { companyId, productId, variationKey: '' },
            },
          },
          {
            process: {
              companyId,
              blocks: {
                some: {
                  assembly: { companyId, productId, variationKey: '' },
                },
              },
            },
          },
        ],
      },
      select: { kind: true, options: { select: { resourceId: true } } },
    });
  }

  /**
   * Os papéis do produto (Maicol, 20/12/2026): os materiais em folha da
   * linha de papel da composição, que entram por Acrescentar › Material.
   */
  private async papersOf(companyId: string, productId: string) {
    const lines = await this.linesOf(companyId, productId, ['SHEET_YIELD']);
    const ids = [
      ...new Set(
        lines
          .filter((line) => line.kind === 'MATERIAL')
          .flatMap((line) => line.options)
          .map((option) => materialIdOf(option.resourceId))
          .filter((id): id is string => !!id),
      ),
    ];
    if (!ids.length) return [];
    return this.prisma.material.findMany({
      where: { companyId, id: { in: ids }, shape: 'SHEET', active: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  /**
   * A tabela de papel e cores nasce da composição (Maicol, 20/12/2026): o
   * papel que entrou na linha de material ganha uma combinação com cada cor
   * que a impressora vende. A combinação desmarcada não volta: só o papel
   * que ainda não tem nenhuma recebe as dele. O papel que saiu da composição
   * leva as combinações sem preço; a que tem preço fica, para quem monta
   * decidir.
   */
  async syncTable(companyId: string, productId: string) {
    const offer = await this.forProduct(companyId, productId);
    if (!offer.printProduct) return;
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: { _count: { select: { items: true } } },
    });
    // Kit não tem variação
    if (!product || product._count.items > 1) return;

    const rows = await this.prisma.productVariation.findMany({
      where: { productId },
      select: {
        id: true,
        name: true,
        paperId: true,
        colors: true,
        unitPrice: true,
        position: true,
        _count: { select: { priceTiers: true, assemblies: true } },
      },
    });
    const inLine = new Set(offer.paperIds);
    const gone = rows.filter(
      (row) =>
        row.paperId &&
        row.colors &&
        !inLine.has(row.paperId) &&
        row.unitPrice === null &&
        !row._count.priceTiers &&
        !row._count.assemblies,
    );
    const having = new Set(
      rows.filter((row) => row.paperId && row.colors).map((row) => row.paperId),
    );
    const colors = offer.hasPrintLine
      ? offer.colors.filter((code) => TABLE_COLOR_CODES.includes(code))
      : [];
    const papers = colors.length
      ? (await this.papersOf(companyId, productId)).filter(
          (paper) => !having.has(paper.id),
        )
      : [];
    if (!gone.length && !papers.length) return;

    const taken = new Set(rows.map((row) => row.name.trim().toLowerCase()));
    let position = rows.reduce((max, row) => Math.max(max, row.position), -1);
    const fresh = papers.flatMap((paper) =>
      colors
        .map((code) => ({
          productId,
          name: `${paper.name} · ${code}`,
          paperId: paper.id,
          colors: code,
        }))
        .filter((row) => !taken.has(row.name.trim().toLowerCase()))
        .map((row) => ({ ...row, position: ++position })),
    );
    await this.prisma.$transaction(async (tx) => {
      if (gone.length) {
        await tx.productVariation.deleteMany({
          where: { productId, id: { in: gone.map((row) => row.id) } },
        });
      }
      if (fresh.length) await tx.productVariation.createMany({ data: fresh });
    });
  }

  /**
   * O que o produto pode oferecer: as cores da impressora em que ele imprime
   * e os papéis da composição dele. A impressora é a dona das configurações
   * usadas nas linhas de print da composição padrão (as do produto e as do
   * processo).
   */
  async forProduct(companyId: string, productId: string) {
    const lines = await this.linesOf(companyId, productId, PRINT_FORMULAS);
    const paperIds = (await this.papersOf(companyId, productId)).map(
      (paper) => paper.id,
    );
    const resourceIds = [
      ...new Set(
        lines.flatMap((line) =>
          line.options.map((option) => option.resourceId),
        ),
      ),
    ];
    const setupIds = resourceIds
      .filter((id) => id.startsWith('machine:'))
      .map((id) => id.slice('machine:'.length));
    // A máquina agrupada aparece como o modo do grupo dela
    const groupIds = [
      ...new Set(
        resourceIds
          .filter((id) => id.startsWith('machine-group:'))
          .map(
            (id) => parseGroupRef(id.slice('machine-group:'.length)).groupId,
          ),
      ),
    ];
    // O tipo Gráfica é o impresso, mesmo antes de escolher a impressora
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: {
        structure: true,
        items: {
          orderBy: { name: 'asc' },
          take: 1,
          select: { width: true, height: true },
        },
      },
    });
    const printProduct = product?.structure === 'SHEET';
    // O tamanho final da peça; nulo é a folha inteira
    const piece = product?.items[0];
    const size =
      piece?.width && piece.height
        ? { width: piece.width, height: piece.height }
        : null;
    const empty = {
      printProduct,
      size,
      hasPrintLine: lines.length > 0,
      machine: null as { id: string; name: string } | null,
      configured: false,
      colors: [] as string[],
      paperIds,
    };
    if (!setupIds.length && !groupIds.length) return empty;

    const assets = await this.prisma.asset.findMany({
      where: {
        companyId,
        active: true,
        OR: [
          { setups: { some: { id: { in: setupIds } } } },
          { groupId: { in: groupIds } },
        ],
      },
      select: {
        id: true,
        name: true,
        digitalPrint: true,
        group: { select: { id: true, name: true } },
      },
      orderBy: { name: 'asc' },
    });
    if (!assets.length) return empty;
    // Uma máquina sozinha, ou as do grupo somadas: o grupo oferece as cores
    // de qualquer uma das máquinas dele
    const printers = assets
      .map((asset) => parseDigitalPrinter(asset.digitalPrint))
      .filter((printer): printer is DigitalPrinter => !!printer);
    const group = assets.find((asset) => asset.group)?.group ?? null;
    const first =
      assets.find((asset) => parseDigitalPrinter(asset.digitalPrint)) ??
      assets[0];
    const merged = {
      colorSetupId:
        printers.find((item) => item.colorSetupId)?.colorSetupId ?? null,
      blackSetupId:
        printers.find((item) => item.blackSetupId)?.blackSetupId ?? null,
    };
    return {
      printProduct,
      size,
      hasPrintLine: true,
      machine: group
        ? { id: group.id, name: group.name }
        : { id: first.id, name: first.name },
      configured: printers.length > 0,
      colors: printers.length ? colorsOf(merged) : [],
      paperIds,
    };
  }
}
