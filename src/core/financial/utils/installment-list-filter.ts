import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsDate, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';
import { BaseFilterDTO } from 'src/shared/dto/filter.dto';
import {
  calendarDayKey,
  calendarDayWhere,
  dayRangeOf,
  pureDate,
} from './calendar-day';

const contains = (search: string) => ({
  contains: search,
  mode: 'insensitive' as const,
});

/**
 * Onde a busca procura num título a receber (31/12/2026). Um lugar só para a
 * lista de Contas a receber, o Fluxo financeiro e os totais: a lista
 * procurava por natureza, categoria e número da venda, e os totais não. O
 * total acima da lista somava contas que a busca tinha tirado da tela.
 */
export function receivableSearchWhere(
  search: string,
): Prisma.ReceivableWhereInput[] {
  const where: Prisma.ReceivableWhereInput[] = [
    { client: { name: contains(search) } },
    { description: contains(search) },
    { reference: contains(search) },
    { nature: { description: contains(search) } },
    { subCategory: { description: contains(search) } },
  ];
  const number = parseInt(search, 10);
  if (!isNaN(number)) where.push({ quotation: { quotationNumber: number } });
  return where;
}

/**
 * O mesmo do título a pagar. O fornecedor entra aqui: a lista de Contas a
 * pagar procurava só pelo cliente, e a busca pelo nome do fornecedor não
 * achava nada.
 */
export function payableSearchWhere(search: string): Prisma.PayableWhereInput[] {
  const where: Prisma.PayableWhereInput[] = [
    { supplier: { name: contains(search) } },
    { client: { name: contains(search) } },
    { description: contains(search) },
    { reference: contains(search) },
    { nature: { description: contains(search) } },
    { subCategory: { description: contains(search) } },
  ];
  const number = parseInt(search, 10);
  if (!isNaN(number)) where.push({ quotation: { quotationNumber: number } });
  return where;
}

/**
 * Os filtros que Contas a receber e Contas a pagar dividem com o Fluxo
 * financeiro (28/10/2026, LITE part3 item 2): período por vencimento ou por
 * pagamento, conta bancária e ordem. Antes as duas listas só filtravam por
 * forma de pagamento e status.
 */
export class InstallmentListFilterDto extends BaseFilterDTO {
  @IsOptional()
  @Transform(({ value }) => (value ? new Date(value) : undefined))
  @IsDate()
  startDate?: Date;

  @IsOptional()
  @Transform(({ value }) => (value ? new Date(value) : undefined))
  @IsDate()
  endDate?: Date;

  // O nome do período escolhido na tela (mês atual, próximos 7 dias...). As
  // datas já vêm calculadas em startDate e endDate; aqui é só aceito
  @IsOptional()
  @IsString()
  period?: string;

  @IsOptional()
  @IsIn(['dueDate', 'paidDate'])
  dateType?: 'dueDate' | 'paidDate';

  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  sort?: 'asc' | 'desc';

  // A empresa (CNPJ) da conta: só os títulos dela (LL-1)
  @IsOptional()
  @IsUUID('all')
  subCompanyId?: string;
}

/**
 * Os títulos de uma empresa (CNPJ) da conta (LL-1; Maicol, 20 e 28/11/2026):
 * o título guarda a empresa; o que nasceu de uma venda herda a da venda; e
 * o que não tem nenhuma das duas é da empresa padrão, a principal (o que
 * vale para tudo o que existia antes da separação). Sem empresa pedida,
 * nulo: a lista não filtra.
 */
export function titleCompanyWhere(
  subCompanyId: string | undefined | null,
  principalId: string,
) {
  if (!subCompanyId) return null;
  if (subCompanyId !== principalId) {
    return {
      OR: [
        { subCompanyId },
        { subCompanyId: null, quotation: { subCompanyId } },
      ],
    };
  }
  return {
    OR: [
      { subCompanyId },
      { subCompanyId: null, quotationId: null },
      {
        subCompanyId: null,
        quotation: {
          OR: [{ subCompanyId: null }, { subCompanyId: principalId }],
        },
      },
    ],
  };
}

/**
 * As vendas (orçamentos e ordens) de uma empresa da conta (LL-1): a venda
 * guarda a empresa que a emitiu; a que não tem é da principal.
 */
export function saleCompanyWhere(
  subCompanyId: string | undefined | null,
  principalId: string,
) {
  if (!subCompanyId) return null;
  return subCompanyId === principalId
    ? { OR: [{ subCompanyId: null }, { subCompanyId: principalId }] }
    : { subCompanyId };
}

/** As empresas da conta: a principal e as que estão sob ela. */
export const accountCompaniesWhere = (principalId: string) => ({
  OR: [{ id: principalId }, { principalCompanyId: principalId }],
});

/**
 * O campo de data da lista e o where do período e da conta. Na visão por
 * pagamento só entram as parcelas pagas ou provisionadas, pela mesma data
 * que o Fluxo financeiro usa (installmentListDate).
 */
export function installmentListWhere(dto: InstallmentListFilterDto) {
  const field: 'dueDate' | 'paidDate' =
    dto.dateType === 'paidDate' ? 'paidDate' : 'dueDate';
  const where: Record<string, unknown> = {};

  // O período em dias de calendário: a baixa feita depois das 21h é do
  // próprio dia, e não do seguinte (calendar-day.ts)
  const range = dayRangeOf(dto.startDate, dto.endDate);

  if (field === 'paidDate') {
    // Como no Fluxo: a provisionada (paidDate só sai na compensação) vale
    // pelo provisionDate, e a compensada também, que é a data exibida
    const provisioned = calendarDayWhere('provisionDate', range);
    where.AND = [
      {
        OR: provisioned
          ? [
              provisioned,
              {
                AND: [
                  { provisionDate: null },
                  calendarDayWhere('paidDate', range),
                ],
              },
            ]
          : [{ provisionDate: { not: null } }, { paidDate: { not: null } }],
      },
    ];
  } else {
    const due = calendarDayWhere('dueDate', range);
    if (due) where.AND = [due];
  }

  if (dto.bankAccountId) where.bankAccountId = dto.bankAccountId;

  return { field, where, sort: dto.sort === 'asc' ? 'asc' : 'desc' } as const;
}

interface InstallmentDates {
  id: string;
  dueDate: Date;
  paidDate: Date | null;
  provisionDate: Date | null;
}

/** A data que posiciona a parcela na lista, a mesma do Fluxo financeiro */
export function installmentListDate(
  installment: Omit<InstallmentDates, 'id'>,
  field: 'dueDate' | 'paidDate',
): Date | null {
  return field === 'paidDate'
    ? (installment.provisionDate ?? installment.paidDate)
    : installment.dueDate;
}

/**
 * As parcelas que passam no filtro, agrupadas por dia de calendário (como no
 * Fluxo: a data gravada com hora cai no dia dela no fuso da operação, não
 * num grupo só seu nem no dia seguinte), na ordem pedida. Devolve o total
 * de dias e os da página, com os ids das parcelas de cada um. A data do
 * grupo é a meia-noite UTC do dia, que a tela lê em UTC.
 */
export function pageInstallmentDays(
  installments: InstallmentDates[],
  field: 'dueDate' | 'paidDate',
  sort: 'asc' | 'desc',
  page: number,
  limit: number,
) {
  const byDay = new Map<string, { date: Date; ids: string[] }>();
  for (const installment of installments) {
    const date = installmentListDate(installment, field);
    if (!date) continue;
    const key = calendarDayKey(date);
    const group = byDay.get(key);
    if (group) group.ids.push(installment.id);
    else byDay.set(key, { date: pureDate(key), ids: [installment.id] });
  }

  const days = [...byDay.entries()]
    .sort(([a], [b]) =>
      sort === 'asc' ? a.localeCompare(b) : b.localeCompare(a),
    )
    .map(([key, group]) => ({ key, ...group }));
  const start = (page - 1) * limit;
  return { total: days.length, days: days.slice(start, start + limit) };
}
