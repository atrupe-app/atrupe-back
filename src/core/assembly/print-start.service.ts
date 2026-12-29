import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { parseGroupRef } from '../asset/group-cost';
import {
  AssemblyResourceService,
  RESOURCE_PAGE_LIMIT,
} from './assembly-resource.service';
import { PRINT_FORMULAS, PRINT_ONLY_SHEET } from './composition-lines';
import { MAX_OPTIONS } from './dto/composition.dto';
import { ProductCreateLineDto } from './dto/assembly.dto';
import { ProductAssemblyService } from './product-assembly.service';

export const PRINT_ALREADY = 'Este produto já tem a impressão na composição';
export const PRINTER_REQUIRED =
  'Escolha uma impressora com a impressão digital configurada. A configuração fica em Patrimônios › Impressão digital.';
export const SECTOR_REQUIRED =
  'A impressora está sem setor. Informe o setor dela em Patrimônios.';

type Ctx = { companyId: string; productId: string };

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

/** O nome da máquina (ou do grupo), sem o nome da configuração. */
export const printerName = (resourceName: string) => {
  const cut = resourceName.lastIndexOf(' · ');
  return cut > 0 ? resourceName.slice(0, cut) : resourceName;
};

/**
 * O produto do tipo Gráfica nasce como impresso (Maicol, 19/12/2026): quem
 * monta escolhe a impressora uma vez, e a etapa de impressão entra na
 * composição com os prints. Os papéis entram depois, por Acrescentar ›
 * Material, como qualquer material (Maicol, 20/12/2026). Só o tipo Gráfica
 * tem impressão.
 */
@Injectable()
export class PrintStartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly resources: AssemblyResourceService,
    private readonly assemblies: ProductAssemblyService,
  ) {}

  /**
   * As impressoras que podem entrar: a máquina (ou o grupo) com a impressão
   * digital configurada. Cada uma aparece uma vez, pelo print colorido; a que
   * só faz preto aparece pelo preto.
   */
  async printers(companyId: string) {
    const { data } = await this.resources.list(companyId, {
      kind: 'MACHINE',
      limit: RESOURCE_PAGE_LIMIT,
    });
    const result: { resourceId: string; name: string }[] = [];
    for (const resource of data) {
      const pair = await this.resources.printPair(
        companyId,
        resource.resourceId,
      );
      if (!pair) continue;
      if (pair.formula === 'PRINT_BLACK' && pair.sibling) continue;
      result.push({
        resourceId: resource.resourceId,
        name: printerName(resource.name),
      });
    }
    return { data: result };
  }

  /** Acrescenta a etapa de impressão ao produto do tipo Gráfica. */
  async start(ctx: Ctx, resourceId: string) {
    const product = await this.assemblies.product(ctx);
    if (product.structure !== 'SHEET') bad(PRINT_ONLY_SHEET);
    const pair = await this.resources.printPair(ctx.companyId, resourceId);
    if (!pair) bad(PRINTER_REQUIRED);

    const assembly = await this.assemblies.assemblyRow(product.id, '');
    const blocks = assembly?.blocks ?? [];
    const linesOf = (block: (typeof blocks)[number]) => [
      ...block.lines,
      ...(block.process?.lines ?? []),
    ];
    if (
      blocks.some((block) =>
        linesOf(block).some((line) =>
          (PRINT_FORMULAS as string[]).includes(line.formula),
        ),
      )
    ) {
      bad(PRINT_ALREADY);
    }

    const printer = await this.printerOf(ctx.companyId, resourceId);

    // A etapa do setor da impressora, se o produto já tem; senão, uma nova
    const own = blocks.find(
      (block) => block.type === 'OWN' && block.sectorId === printer.sectorId,
    );
    if (!own && !printer.sectorId) bad(SECTOR_REQUIRED);
    const blockId =
      own?.id ??
      (
        await this.assemblies.addBlock(ctx, {
          type: 'OWN',
          name: 'Impressão',
          sectorId: printer.sectorId!,
        })
      ).id;

    // A medida do impresso vem do cadastro do produto: a etapa não pede
    // largura e altura no orçamento
    // A etapa deixa a medida livre (Maicol, 20/12/2026): no orçamento o
    // vendedor escolhe Folha inteira ou Personalizado, como no LITE. Sem
    // medida, a peça é a folha; o produto de tamanho fixo já abre com a dele
    await this.assemblies.updateBlock(ctx, blockId, {
      rules: { dimension: 'FREE_SIZE' },
    });

    // O produto que veio do LITE já tem a tabela de papel e cores (Maicol,
    // 20/12/2026): os papéis dela entram na linha de papel da etapa, para a
    // composição calcular o custo de cada combinação sem refazer a tabela
    const hasPaper = blocks.some((block) =>
      linesOf(block).some(
        (line) => line.kind === 'MATERIAL' && line.formula === 'SHEET_YIELD',
      ),
    );
    const paperIds = hasPaper ? [] : await this.tablePapers(ctx);
    if (paperIds.length) {
      await this.assemblies.addLine(ctx, blockId, {
        name: 'Papel',
        kind: 'MATERIAL',
        mode: 'CHOOSE',
        resourceIds: paperIds,
        perUnit: 1,
        formula: 'SHEET_YIELD',
      } as ProductCreateLineDto);
    }
    await this.assemblies.addLine(ctx, blockId, {
      name: 'Impressão',
      kind: 'MACHINE',
      mode: 'SINGLE',
      resourceIds: [resourceId],
      perUnit: 1,
      formula: 'PRINT_COLOR',
    } as ProductCreateLineDto);
    return { blockId };
  }

  /**
   * A linha de papel acompanha a tabela (Maicol, 20/12/2026: "manter o que
   * construímos aqui e agregar os recursos do PRO"). No PRO o produto de
   * gráfica continua com a mesma escolha de papéis do LITE: o papel que
   * entra na tabela entra na linha de papel da composição, e o que sai da
   * tabela sai da linha. Sem a impressão na composição, nada acontece.
   */
  async syncLine(ctx: Ctx) {
    const product = await this.assemblies.product(ctx);
    if (product.structure !== 'SHEET') return;
    const assembly = await this.assemblies.assemblyRow(product.id, '');
    const blocks = assembly?.blocks ?? [];
    const isPaper = (line: { kind: string; formula: string }) =>
      line.kind === 'MATERIAL' && line.formula === 'SHEET_YIELD';
    const isPrint = (line: { formula: string }) =>
      (PRINT_FORMULAS as string[]).includes(line.formula);
    const printBlock = blocks.find((block) => block.lines.some(isPrint));
    const paperBlock = blocks.find((block) => block.lines.some(isPaper));
    if (!printBlock && !paperBlock) return;

    const wanted = await this.tablePapers(ctx);
    if (!paperBlock) {
      if (!wanted.length) return;
      await this.assemblies.addLine(ctx, printBlock!.id, {
        name: 'Papel',
        kind: 'MATERIAL',
        mode: 'CHOOSE',
        resourceIds: wanted,
        perUnit: 1,
        formula: 'SHEET_YIELD',
      } as ProductCreateLineDto);
      return;
    }
    const line = paperBlock.lines.find(isPaper)!;
    // Linha de um papel só não tem opções para acompanhar
    if (line.mode !== 'CHOOSE') return;
    const current = new Set(line.options.map((option) => option.resourceId));
    for (const resourceId of wanted) {
      if (current.has(resourceId)) continue;
      await this.assemblies.addOption(ctx, paperBlock.id, line.id, {
        resourceId,
      } as never);
    }
    // A tabela vazia não esvazia a linha: a linha precisa de um papel
    if (!wanted.length) return;
    const keep = new Set(wanted);
    for (const option of line.options) {
      if (keep.has(option.resourceId)) continue;
      await this.assemblies.removeOption(
        ctx,
        paperBlock.id,
        line.id,
        option.id,
      );
    }
  }

  /**
   * Os papéis que a tabela do produto já vende, como recursos da composição:
   * só o papel ativo que a composição consegue usar.
   */
  private async tablePapers(ctx: Ctx) {
    const rows = await this.prisma.productVariation.findMany({
      where: {
        productId: ctx.productId,
        paperId: { not: null },
        paper: { companyId: ctx.companyId, shape: 'SHEET', active: true },
      },
      select: { paperId: true },
      orderBy: { position: 'asc' },
    });
    const ids = [
      ...new Set(rows.map((row) => `material:${row.paperId}`)),
    ].slice(0, MAX_OPTIONS);
    if (!ids.length) return [];
    const found = await this.resources.resolve(ctx.companyId, ids);
    return ids.filter((id) => found.has(id));
  }

  /** O setor da máquina (ou das máquinas do grupo). */
  private async printerOf(companyId: string, resourceId: string) {
    const machine = 'machine:';
    const group = 'machine-group:';
    const assets = await this.prisma.asset.findMany({
      where: {
        companyId,
        active: true,
        ...(resourceId.startsWith(machine)
          ? { setups: { some: { id: resourceId.slice(machine.length) } } }
          : {
              groupId: parseGroupRef(resourceId.slice(group.length)).groupId,
            }),
      },
      select: { sectorId: true },
      orderBy: { name: 'asc' },
    });
    return {
      sectorId: assets.find((asset) => asset.sectorId)?.sectorId ?? null,
    };
  }
}
