import {
  BadRequestException,
  Injectable,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';

import { CreateDeliveryScheduleDto } from './dto/create-delivery-schedule.dto';
import { UpdateDeliveryScheduleDto } from './dto/update-delivery-schedule.dto';
import { PrismaService } from 'src/config/prisma/prisma.service';
import {
  DeliverySchedule,
  DeliveryScheduleStatus,
  Prisma,
} from '@prisma/client';
import { DeliveryScheduleFitlerDto } from './dto/filter.dto';
import { consumeSale } from '../../stock/stock-consumption';
import { compositionMeasure } from '../quotation/quotation-items.service';
import {
  billedInOldSystem,
  oldSystemTitleIds,
} from '../quotation/old-system-title';
import {
  parseProjectDayBoundary,
  toProjectDateKey,
} from '../../fiscal/utils/project-date.util';

/** "4 un · 1 × 0,5 m" (design §7), pelas linhas de medida do item. */
const mm = (value: number) =>
  (value / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const measureOf = (
  quantity: number,
  lines: { quantity: number; width: number | null; height: number | null }[],
) => {
  // As peças contam como na composição do item (5.1, 29/10/2026): as da
  // primeira linha; vezes a quantidade do produto só no de vários itens
  const {
    quantity: total,
    width,
    height,
  } = compositionMeasure(quantity, lines);
  const size =
    width && height
      ? ` · ${mm(width)} × ${mm(height)} m`
      : width
        ? ` · ${mm(width)} m`
        : '';
  return `${total} un${size}`;
};

/**
 * Os itens da ordem com as etapas de cada um: as tarefas, quando a venda segue
 * o gerenciador; senão, as etapas por item da agenda (LITE, §4.7).
 */
const itemsOf = (
  products: {
    id: string;
    description: string | null;
    quantity: number;
    items: { quantity: number; width: number | null; height: number | null }[];
    lines?: {
      name: string;
      product: { items: { sectorId: string | null }[] } | null;
    }[];
  }[],
  tasks: {
    id: string;
    quotationProductId: string | null;
    stageName: string;
    status: string;
    sectorId: string | null;
    sectorName: string;
    notes?: string | null;
    prevStatus?: string | null;
  }[],
  editable = false,
) =>
  products.map((product) => ({
    id: product.id,
    name: product.description ?? '',
    quantity: product.quantity,
    measure: measureOf(product.quantity, product.items),
    stages: tasks
      .filter((task) => task.quotationProductId === product.id)
      .map((task) => ({
        id: task.id,
        name: task.stageName,
        sectorId: task.sectorId,
        sector: task.sectorName,
        status: task.status,
        notes: task.notes ?? null,
        prevStatus: task.prevStatus ?? null,
        // O que este setor faz a mais neste item: os complementos da etapa
        // dele (20/12/2026). Dois do mesmo setor ficam no mesmo ícone
        complements: (product.lines ?? [])
          .filter(
            (line) =>
              !!task.sectorId &&
              line.product?.items[0]?.sectorId === task.sectorId,
          )
          .map((line) => line.name),
        // A etapa do item que se troca na agenda (LITE): a rota é
        // sale/production-stage/item/:id
        editable,
      })),
  }));

export interface DeliveryScheduleGroup {
  date: string;
  deliveries: DeliverySchedule[];
}
@Injectable()
export class DeliveryScheduleService {
  constructor(private readonly prisma: PrismaService) {}

  create(
    createDeliveryScheduleDto: CreateDeliveryScheduleDto,
    companyId: string,
  ) {
    // A agenda nasce com a empresa da sessão (antes ficava sem empresa)
    return this.prisma.deliverySchedule.create({
      data: { ...createDeliveryScheduleDto, companyId },
    });
  }

  async findAll(dto: DeliveryScheduleFitlerDto) {
    try {
      let where: Prisma.DeliveryScheduleWhereInput = {};
      const quotationFilters: Prisma.QuotationWhereInput = {};

      if (dto.companyId) {
        where = { ...where, companyId: dto.companyId };
      }

      // A agenda tirada da lista (o "excluir" da agenda, e as vendas da
      // versão anterior na passagem para a nova) não aparece, como no painel
      where = { ...where, isActive: true };

      // Busca por texto - acumulando em quotationFilters
      if (dto.search) {
        quotationFilters.OR = [
          { description: { contains: dto.search, mode: 'insensitive' } },
          {
            client: { name: { contains: dto.search, mode: 'insensitive' } },
          },
          {
            seller: {
              user: { name: { contains: dto.search, mode: 'insensitive' } },
            },
          },
        ];
      }

      if (dto.status) {
        where = { ...where, status: dto.status };
      }

      // Filtro por setor (GP-46): a entrega com uma etapa daquele setor que
      // ainda não terminou nem foi cancelada
      if (dto.stageId) {
        where = {
          ...where,
          productionStages: {
            some: {
              stageId: dto.stageId,
              status: { notIn: ['DONE', 'CANCELED'] },
            },
          },
        };
      }

      // O período é o da entrega marcada, no horário de São Paulo (Start
      // atualizado 01/12/2026, item 2)
      const from = dto.startDate
        ? parseProjectDayBoundary(dto.startDate, 'start')
        : null;
      const until = dto.endDate
        ? parseProjectDayBoundary(dto.endDate, 'end')
        : null;
      if (from || until) {
        where = {
          ...where,
          scheduledDate: {
            ...(from && { gte: from }),
            ...(until && { lte: until }),
          },
        };
      }

      if (dto.sellerId) {
        quotationFilters.sellerId = dto.sellerId;
      }

      if (dto.serieId) {
        quotationFilters.seriesId = dto.serieId;
      }

      // Aplicar filtros de quotation se houver algum
      if (Object.keys(quotationFilters).length > 0) {
        where.quotation = { is: quotationFilters };
      }

      // O que ainda está por entregar (a aba padrão não manda a situação)
      const pending =
        !dto.status ||
        dto.status === 'IN_PRODUCTION' ||
        dto.status === 'DELIVERING';

      const [deliveries, total] = await Promise.all([
        this.prisma.deliverySchedule.findMany({
          where,
          include: {
            order: {
              include: {
                quotation: {
                  include: {
                    series: true,
                    client: true,
                    payable: true,
                    receivable: true,
                    // Com projeto no gerenciador (ELITE), as etapas espelham
                    // as tarefas e não se editam aqui (D20). As tarefas dão
                    // as etapas de cada item (agenda em dois níveis, §4.7)
                    productionProject: {
                      select: {
                        id: true,
                        tasks: {
                          select: {
                            id: true,
                            quotationProductId: true,
                            stageName: true,
                            status: true,
                            sectorId: true,
                            sectorName: true,
                          },
                          orderBy: { position: 'asc' },
                        },
                      },
                    },
                    seller: {
                      include: {
                        user: {
                          select: {
                            name: true,
                          },
                        },
                      },
                    },
                    quotationProduct: {
                      include: {
                        items: {
                          orderBy: {
                            createdAt: 'asc',
                          },
                        },
                        // Os complementos do item e a etapa de cada um
                        lines: {
                          where: { product: { isComplement: true } },
                          orderBy: { createdAt: 'asc' },
                          select: {
                            name: true,
                            product: {
                              select: {
                                items: {
                                  orderBy: { position: 'asc' },
                                  take: 1,
                                  select: { sectorId: true },
                                },
                              },
                            },
                          },
                        },
                      },
                      orderBy: {
                        createdAt: 'asc',
                      },
                    },
                  },
                },
              },
            },
            deliveryInfo: true,
            // As etapas de cada item (LITE, §4.7): o segundo nível da agenda
            // quando a venda não segue o gerenciador
            itemStages: {
              select: {
                id: true,
                quotationProductId: true,
                status: true,
                prevStatus: true,
                notes: true,
                order: true,
                fixed: true,
                stage: { select: { id: true, name: true } },
              },
              orderBy: { order: 'asc' },
            },
            productionStages: {
              select: {
                id: true,
                status: true,
                prevStatus: true,
                order: true,
                notes: true,
                stage: {
                  select: {
                    id: true,
                    name: true,
                    icon: true,
                    color: true,
                  },
                },
              },
              orderBy: {
                order: 'asc',
              },
            },
          },
          take: Number(dto.limit),
          skip: (Number(dto.page) - 1) * Number(dto.limit),
          // A agenda é da entrega (Maicol, 01/12/2026): pela data marcada,
          // e não pela data em que a venda foi aprovada. O que está por
          // entregar vem da mais próxima para a mais distante (as atrasadas
          // primeiro); o que já foi entregue, da mais recente para trás
          orderBy: [
            {
              scheduledDate: pending ? 'asc' : 'desc',
            },
            { createdAt: 'desc' },
          ],
        }),
        this.prisma.deliverySchedule.count({ where }),
      ]);

      // Create an array of promises for all the financial data
      const deliveriesWithFinancial = await Promise.all(
        deliveries.map(async (delivery) => {
          let getData = null;
          const sale = delivery.order?.quotation;
          // Já cobrada no sistema antigo: as parcelas são as do título de lá,
          // mesmo com uma cobrança repetida aqui, e a agenda não oferece
          // "Faturar" (24/12/2026)
          const oldTitles =
            sale && delivery.order.isImported
              ? await oldSystemTitleIds(this.prisma, sale.id)
              : [];
          // Pelo orçamento: a busca é por `quotationId`. Ia o id do título, a
          // busca não achava nada e o "Editar parcelas" da agenda não abria
          // (Start atualizado 01/12/2026, item 1)
          if (oldTitles.length) {
            getData = await this.getFinancialDataById(sale.id, oldTitles);
          } else if (sale?.receivable?.[0]) {
            getData = await this.getFinancialDataById(sale.id);
          }
          // O dia da entrega marcada, no horário de São Paulo (a agenda
          // grava a data com horário); sem ela, o dia em que a venda entrou
          const date = toProjectDateKey(
            delivery.scheduledDate ?? delivery.createdAt,
          );
          return {
            date,
            delivery,
            getData,
          };
        }),
      );

      // Now group the results
      const grouped: Record<string, DeliveryScheduleGroup> =
        deliveriesWithFinancial.reduce((acc, { date, delivery, getData }) => {
          if (!acc[date]) {
            acc[date] = {
              date: date,
              deliveries: [],
            };
          }
          acc[date].deliveries.push({
            id: delivery.id,
            deliveryInfoId: delivery.deliveryInfo?.id,
            isActive: delivery.isActive,
            status: delivery.status,
            completed: delivery.completed,
            notes: delivery.notes,
            scheduledDate: delivery.scheduledDate,
            addScheduleTime: delivery.addScheduleTime,
            pendingDescription: delivery.pendingDescription,
            managedByProduction: !!delivery.order?.quotation?.productionProject,

            financial: {
              billed: delivery.order?.quotation
                ? delivery.order.quotation.receivable.length > 0 || !!getData
                : false,
              data: getData,
            },
            order: delivery.order
              ? {
                  id: delivery.order.id,
                  status: delivery.order.status,
                  quotation: delivery.order.quotation
                    ? {
                        id: delivery.order.quotation.id,
                        description: delivery.order.quotation.description,
                        serie: delivery.order.quotation.series
                          ? {
                              id: delivery.order.quotation.series.id,
                              title: delivery.order.quotation.series.title,
                              code: delivery.order.quotation.series.code,
                              quotation:
                                delivery.order.quotation.quotationNumber,
                            }
                          : null,
                        seller: delivery.order.quotation.seller
                          ? {
                              id: delivery.order.quotation.seller.id,
                              name: delivery.order.quotation.seller.name,
                            }
                          : null,
                        client: delivery.order.quotation.client
                          ? {
                              id: delivery.order.quotation.client.id,
                              type: delivery.order.quotation.client.type,
                              name: delivery.order.quotation.client.name,
                              status: delivery.order.quotation.client.status,
                              cnpj: delivery.order.quotation.client.cnpj,
                              cpf: delivery.order.quotation.client.cpf,
                              email: delivery.order.quotation.client.email,
                              phoneNumber:
                                delivery.order.quotation.client.phone,
                            }
                          : null,
                      }
                    : null,
                }
              : null,

            productionStages: delivery.productionStages.map((stage) => ({
              id: stage.id,
              status: stage.status,
              prevStatus: stage.prevStatus,
              notes: stage.notes,
              stage: {
                id: stage.stage.id,
                name: stage.stage.name,
                icon: stage.stage.icon,
              },
              // Veio de uma etapa de cobrança de algum item: não sai do
              // pedido (área 9 §4.16)
              fixed: (delivery.itemStages ?? []).some(
                (item) => item.fixed && item.stage.id === stage.stage.id,
              ),
            })),
            // O segundo nível da agenda (área 9 §4.7, 29/10/2026): os itens
            // da ordem, com a medida e, com projeto no gerenciador, as etapas
            // de cada um (as tarefas). Sem projeto, as etapas por item ainda
            // não existem no dado: a lista vem vazia
            items: itemsOf(
              delivery.order?.quotation?.quotationProduct ?? [],
              delivery.order?.quotation?.productionProject
                ? delivery.order.quotation.productionProject.tasks
                : (delivery.itemStages ?? []).map((stage) => ({
                    id: stage.id,
                    quotationProductId: stage.quotationProductId,
                    stageName: stage.stage.name,
                    status: stage.status,
                    sectorId: stage.stage.id,
                    sectorName: stage.stage.name,
                    notes: stage.notes,
                    prevStatus: stage.prevStatus,
                  })),
              // Sem gerenciador, a etapa do item se troca na agenda
              !delivery.order?.quotation?.productionProject,
            ),
            createdAt: delivery.createdAt,
            updatedAt: delivery.updatedAt,
          });
          return acc;
        }, {});

      return {
        total,
        lastPage: Math.ceil(total / Number(dto.limit)),
        // Os dias na mesma ordem da consulta: o que está por entregar, do
        // mais próximo para o mais distante; o já entregue, ao contrário
        data: Object.values(grouped).sort((a, b) =>
          pending ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date),
        ),
      };
    } catch (error) {
      console.error(error);
      throw new BadRequestException(error.message);
    }
  }

  async findAllQuantity(companyId: string) {
    const allStatuses: DeliveryScheduleStatus[] = [
      'IN_PRODUCTION',
      'DELIVERING',
      'FINISHED',
      'DONE',
    ];

    const result = await this.prisma.deliverySchedule.groupBy({
      by: ['status'],
      where: { companyId, isActive: true, status: { in: allStatuses } },
      _count: true,
    });

    const statusCount = allStatuses.reduce(
      (acc, status) => {
        acc[status] = 0;
        return acc;
      },
      {} as { [K in DeliveryScheduleStatus]: number },
    );

    result.forEach((cur) => {
      statusCount[cur.status] = cur._count;
    });

    const total = Object.values(statusCount).reduce((acc, cur) => acc + cur, 0);

    return {
      ...statusCount,
      ACTIVE: statusCount.IN_PRODUCTION + statusCount.DELIVERING,
      TOTAL: total,
    };
  }

  findOne(id: string) {
    return this.prisma.deliverySchedule.findUnique({ where: { id } });
  }

  update(id: string, updateDeliveryScheduleDto: UpdateDeliveryScheduleDto) {
    return this.prisma.deliverySchedule.update({
      where: { id },
      data: updateDeliveryScheduleDto,
    });
  }

  remove(id: string) {
    return this.prisma.deliverySchedule.update({
      where: { id },
      data: { isActive: false },
    });
  }

  /** As parcelas da venda; com `titleIds`, as desses títulos. */
  async getFinancialDataById(quotationId: string, titleIds?: string[]) {
    const receivables = await this.prisma.receivable.findMany({
      where: titleIds ? { id: { in: titleIds } } : { quotationId },
      select: {
        id: true,
        totalAmount: true,
        description: true,
        notes: true,
        status: true,
        referenceDate: true,
        client: { select: { id: true, name: true } },
        nature: { select: { id: true, description: true } },
        subCategory: { select: { id: true, description: true } },
        installments: {
          select: {
            id: true,
            status: true,
            paymentCondition: {
              select: { id: true, name: true },
            },
            amount: true,
            paidAmount: true,
            additionalFee: true,
            dueDate: true,
            paidDate: true,
            installmentNumber: true,
          },
          orderBy: { installmentNumber: 'asc' },
        },
      },
    });

    if (!receivables || receivables.length === 0) {
      return null;
    }

    // Retornar dados combinados de todos os receivables do orçamento
    const totalAmount = receivables.reduce(
      (sum, receivable) => sum + (receivable.totalAmount || 0),
      0,
    );
    const totalPaid = receivables.reduce((sum, receivable) => {
      return (
        sum +
        receivable.installments.reduce((installmentSum, installment) => {
          return installmentSum + (installment.paidAmount || 0);
        }, 0)
      );
    }, 0);

    // Combinar todas as parcelas de todos os receivables
    const allInstallments = receivables
      .flatMap((receivable) =>
        receivable.installments.map((installment) => ({
          id: installment.id,
          status: installment.status,
          value: installment.amount || 0,
          additionalFee: installment.additionalFee || 0,
          dueDate: installment.dueDate,
          paidValue: installment.paidAmount || 0,
          paymentDate: installment.paidDate,
          installmentNumber: installment.installmentNumber,
          receivableDescription: receivable.description,
          // O "Receber" da agenda abre a janela de baixa do financeiro, que
          // começa pela forma da parcela, como no Fluxo financeiro
          // (01/12/2026)
          paymentCondition: installment.paymentCondition,
        })),
      )
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());

    return {
      id: receivables[0].id, // ID do primeiro receivable (principal)
      totalValue: totalAmount,
      totalPaid: totalPaid,
      description:
        receivables.find((r) => !r.description?.includes('Entrada'))
          ?.description || receivables[0].description,
      client: receivables[0].client,
      subCategory: receivables[0].subCategory,
      nature: receivables[0].nature,
      installmentsQuantity: allInstallments.length,
      period: receivables[0].referenceDate,
      notes: receivables[0].notes,
      status: receivables[0].status,
      installments: allInstallments,
    };
  }

  /**
   * Concluir várias entregas de uma vez (Maicol, 09/12/2026): só o
   * administrador, na Agenda de entrega. Cada uma passa pelo mesmo caminho
   * do "Finalizar serviço"; a já entregue ou de outra empresa fica de fora.
   */
  async finishMany(ids: string[], companyId: string) {
    const schedules = await this.prisma.deliverySchedule.findMany({
      where: {
        id: { in: [...new Set(ids)] },
        isActive: true,
        OR: [
          { companyId },
          { companyId: null, order: { quotation: { companyId } } },
        ],
      },
      select: { id: true, status: true },
    });
    let finished = 0;
    let skipped = 0;
    for (const { id, status } of schedules) {
      if (status === 'DONE' || status === 'FINISHED') {
        skipped++;
        continue;
      }
      await this.finishDeliverySchedule(id);
      finished++;
    }
    return { finished, skipped: skipped + (ids.length - schedules.length) };
  }

  async finishDeliverySchedule(id: string) {
    try {
      const deliverySchedule = await this.prisma.deliverySchedule.findUnique({
        where: { id },
        select: {
          id: true,
          order: {
            select: {
              id: true,
            },
          },
          quotation: {
            select: {
              id: true,
              receivable: true,
            },
          },
        },
      });

      if (!deliverySchedule) {
        throw new NotFoundException('Agendamento de entrega não encontrado.');
      }

      // Já cobrada, aqui ou no sistema antigo, vai a Finalizados; senão, a
      // "A faturar", que o Start não tem
      const billed =
        deliverySchedule.quotation.receivable.length > 0 ||
        (await billedInOldSystem(this.prisma, deliverySchedule.quotation.id));

      const finished = await this.prisma.$transaction(async (prisma) => {
        const status = billed ? 'DONE' : 'FINISHED';
        try {
          await prisma.deliverySchedule.update({
            where: { id },
            data: { status: status },
          });

          // A data da entrega: o painel inicial conta por ela as entregues do
          // mês e as vendas entregues sem recebimento (01/12/2026). Até aqui
          // só a importação do legado gravava o campo
          await prisma.order.update({
            where: { id: deliverySchedule.order.id },
            data: { status: 'FINISHED', deliveredAt: new Date() },
          });
        } catch (error) {
          throw new InternalServerErrorException(
            'Não foi possível atualizar o agendamento de entrega e a situação da ordem.',
            {
              cause: error,
            },
          );
        }
      });
      // A baixa por consumo da venda (ES-7), se o projeto não a fez antes:
      // fora da transação, uma falha não desfaz a entrega
      await consumeSale(
        this.prisma,
        deliverySchedule.quotation.id,
        'Agenda de entrega',
      ).catch(() => undefined);
      return finished;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      if (error instanceof InternalServerErrorException) {
        throw error;
      }
      throw new InternalServerErrorException(
        'Não foi possível concluir o agendamento de entrega.',
        {
          cause: error,
        },
      );
    }
  }
}
