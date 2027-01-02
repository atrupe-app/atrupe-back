import { BadRequestException } from '@nestjs/common';
import { CashRoundingType, Prisma } from '@prisma/client';
import { addDays } from 'date-fns';
import { counterCardNote } from '../receivable/settlement-notes';
import { calendarDateBR } from '../utils/calendar-day';
import { FinancialNotesUtil } from '../utils/financial-notes.util';
import { postMovement, toReais } from './cash-ledger';

type Tx = Prisma.TransactionClient;

/** A forma na tela do caixa (FC-9): dinheiro, PIX ou cartão. */
export type CashMethod = 'CASH' | 'PIX' | 'CARD';

/** Uma parte do recebimento, em centavos. */
export type ReceiptPart = {
  method: CashMethod;
  paymentConditionId: string;
  bankAccountId?: string | null;
  amount: number;
  /**
   * Cartão: em quantas parcelas. É a linha da taxa da operadora e, com duas
   * ou mais, em quantas parcelas o recebimento entra no a receber
   */
  installments?: number;
  /**
   * Cartão parcelado em conta que não é operadora (02/01/2027): as parcelas
   * ficam provisionadas no a receber, e o valor não entra no movimento do
   * fechamento da frente de caixa. Quem marca é o `resolveParts`
   */
  provisioned?: boolean;
};

/** Em quantas parcelas a parte entra no a receber: só o cartão parcela. */
export const cardInstallmentsOf = (part: {
  method: string;
  installments?: number | null;
}) =>
  part.method === 'CARD'
    ? Math.max(1, Math.round(Number(part.installments) || 1))
    : 1;

/**
 * Divide o valor, em centavos, nas parcelas: inteiras, com a diferença na
 * última. A mesma conta das parcelas do orçamento (`splitCents` do front).
 */
export const splitCents = (total: number, qty: number): number[] => {
  const count = Math.max(Math.round(qty) || 1, 1);
  const whole = Math.round(total || 0);
  const each = Math.floor(whole / count);
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? whole - each * (count - 1) : each,
  );
};

/**
 * De quantos em quantos dias vencem as parcelas do cartão: o intervalo do
 * cadastro da forma; sem ele, 30 dias, como no orçamento.
 */
export const cardIntervalOf = (condition?: { dayInterval?: number | null }) =>
  condition?.dayInterval && condition.dayInterval > 0
    ? condition.dayInterval
    : 30;

/**
 * O limite do arredondamento no balcão para a venda (FC-18): em valor
 * (centavos) ou em percentual do total (centésimos de ponto).
 */
export const roundingOf = (
  front: { roundingType: CashRoundingType; roundingLimit: number },
  total: number,
) =>
  front.roundingType === 'PERCENT'
    ? Math.floor((Math.max(0, total) * front.roundingLimit) / 10000)
    : front.roundingLimit;

/** A forma da configuração da venda rápida (dinheiro, pix, cartao). */
export const METHOD_SETTING: Record<CashMethod, string> = {
  CASH: 'dinheiro',
  PIX: 'pix',
  CARD: 'cartao',
};

export const METHOD_LABEL: Record<CashMethod, string> = {
  CASH: 'Dinheiro',
  PIX: 'PIX',
  CARD: 'Cartão',
};

/**
 * A conta que o sistema escolhe sozinho para a forma (CX-2, regra de
 * 26/10/2026): a tela de contas não marca mais uma "padrão". Dinheiro vai
 * para a Caixa Empresa (banco 000) e, sem ela, para o primeiro caixa físico;
 * as outras formas, para a primeira conta ativa que recebe a forma (a mais
 * antiga). Sem a forma do caixa (o faturamento), vale a regra da forma de
 * pagamento. Sem nenhuma conta, nulo.
 */
export async function accountForMethod(
  tx: Tx,
  companyId: string,
  paymentConditionId: string,
  method?: CashMethod,
): Promise<string | null> {
  if (method === 'CASH') {
    const drawers = await tx.bankAccount.findMany({
      where: {
        companyId,
        isActive: true,
        OR: [{ bank: { code: '000' } }, { kind: 'CASH' }],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, bank: { select: { code: true } } },
    });
    const company = drawers.find((account) => account.bank?.code === '000');
    return (company ?? drawers[0])?.id ?? null;
  }
  const rule = await tx.bankAccountCashControl.findFirst({
    where: {
      paymentConditionId,
      acceptIncomes: true,
      bankAccount: { companyId, isActive: true },
    },
    orderBy: { bankAccount: { createdAt: 'asc' } },
    select: { bankAccountId: true },
  });
  return rule?.bankAccountId ?? null;
}

/** O tipo do cadastro da forma (`payment_methods.code`) no balcão */
const BALCAO_METHOD: Record<string, CashMethod | undefined> = {
  DIN: 'CASH',
  PIX: 'PIX',
  CRD: 'CARD',
  DEB: 'CARD',
};

/**
 * A conta de cada parte (CX-2): a escolhida, se for da empresa e estiver
 * ativa; senão a da frente de caixa para aquela forma (cada frente pode ter
 * a sua) e, por fim, a que o sistema escolhe para a forma
 * (`accountForMethod`). PIX e cartão precisam de conta: é para ela que o
 * valor vai; o dinheiro da frente de caixa fica na gaveta até o fechamento.
 */
export async function resolveParts(
  tx: Tx,
  companyId: string,
  parts: ReceiptPart[],
  options: {
    cashNeedsAccount: boolean;
    frontAccounts?: Partial<Record<CashMethod, string | null>>;
  },
): Promise<ReceiptPart[]> {
  const conditionIds = [...new Set(parts.map((p) => p.paymentConditionId))];
  const conditions = await tx.paymentCondition.findMany({
    where: { id: { in: conditionIds }, companyId },
    select: {
      id: true,
      name: true,
      acceptInstallments: true,
      maxInstallments: true,
      paymentMethod: { select: { code: true } },
    },
  });
  if (conditions.length !== conditionIds.length) {
    throw new BadRequestException('Forma de pagamento não encontrada');
  }
  // O balcão só recebe à vista (VR-11, 16/11/2026): dinheiro, PIX e cartão,
  // pelo tipo do cadastro. Boleto, cheque, depósito e os outros vão pela
  // venda padrão, que gera o título em A receber
  for (const part of parts) {
    const condition = conditions.find((c) => c.id === part.paymentConditionId);
    const method = BALCAO_METHOD[condition?.paymentMethod?.code ?? ''];
    if (!method || method !== part.method) {
      throw new BadRequestException(
        `${condition?.name ? `A forma "${condition.name}"` : 'Esta forma'} não é recebida no balcão, que só aceita dinheiro, PIX e cartão. Para boleto ou faturar, passe a venda para venda padrão`,
      );
    }
    // O cartão parcelado (02/01/2027) segue o cadastro da forma, como as
    // parcelas do orçamento: até o máximo dela
    const qty = cardInstallmentsOf(part);
    if (qty > 1) {
      const max = condition?.acceptInstallments
        ? Math.max(1, condition.maxInstallments ?? 1)
        : 1;
      if (qty > max) {
        throw new BadRequestException(
          max > 1
            ? `A forma "${condition?.name}" aceita até ${max} parcelas`
            : `A forma "${condition?.name}" não aceita parcelar`,
        );
      }
      if (part.amount < qty) {
        throw new BadRequestException(
          'O valor no cartão é menor que o número de parcelas',
        );
      }
    }
  }
  const resolved: ReceiptPart[] = [];
  for (const part of parts) {
    let bankAccountId: string | null = null;
    if (part.bankAccountId) {
      const chosen = await tx.bankAccount.findFirst({
        where: { id: part.bankAccountId, companyId, isActive: true },
        select: { id: true },
      });
      if (!chosen) throw new BadRequestException('Conta não encontrada');
      bankAccountId = chosen.id;
    }
    // A conta da frente para a forma; inativa, vale a padrão
    const frontAccount = options.frontAccounts?.[part.method];
    if (!bankAccountId && frontAccount) {
      const front = await tx.bankAccount.findFirst({
        where: { id: frontAccount, companyId, isActive: true },
        select: { id: true },
      });
      bankAccountId = front?.id ?? null;
    }
    if (!bankAccountId && !part.bankAccountId) {
      bankAccountId = await accountForMethod(
        tx,
        companyId,
        part.paymentConditionId,
        part.method,
      );
    }
    if (
      !bankAccountId &&
      (part.method !== 'CASH' || options.cashNeedsAccount)
    ) {
      throw new BadRequestException(
        `Escolha a conta do ${METHOD_LABEL[part.method]}: nenhuma conta ativa recebe essa forma em Contas bancárias`,
      );
    }
    // Cartão parcelado: na operadora o valor segue a FC-10 (entra cheio no
    // fechamento e sai na liquidação); nas outras contas, cada parcela fica
    // provisionada até o dinheiro dela cair
    let provisioned = false;
    if (cardInstallmentsOf(part) > 1 && bankAccountId) {
      const account = await tx.bankAccount.findUnique({
        where: { id: bankAccountId },
        select: { kind: true },
      });
      provisioned = account?.kind !== 'CARD';
    }
    const { provisioned: _sent, ...sent } = part;
    resolved.push({
      ...sent,
      bankAccountId,
      ...(provisioned ? { provisioned: true } : {}),
    });
  }
  return resolved;
}

/**
 * Registra o recebimento da venda no a receber: um título por venda, com uma
 * parcela por parte recebida e a parcela do que falta, que encolhe a cada
 * recebimento. Assim a venda do balcão aparece no Fluxo e nos relatórios
 * pelo recebido.
 *
 * - `drawer` (frente de caixa): a parte fica paga, sem lançar na conta; o
 *   dinheiro chega às contas no fechamento da sessão, um movimento por forma.
 * - `direct` (cobrar na hora): o dinheiro entra realizado na conta padrão;
 *   PIX e cartão ficam provisionados na conta padrão da forma (FC-10).
 *
 * O cartão parcelado (Maicol, 02/01/2027): o caixa recebe o valor cheio, e o
 * a receber ganha uma parcela por mês (4x de R$ 250,00 na venda de
 * R$ 1.000,00), cada uma com o vencimento dela, para conciliar quando o
 * dinheiro cair. Ficam provisionadas; na frente de caixa com a conta da
 * operadora ficam pagas, porque o valor vai cheio para a operadora no
 * fechamento e sai dela na liquidação (FC-10). As Observações do título
 * dizem o que foi feito.
 *
 * As partes já vêm com a conta (`resolveParts`).
 */
export async function recordSaleReceipt(
  tx: Tx,
  input: {
    companyId: string;
    quotationId: string;
    clientId: string | null;
    reference: string;
    /** O valor da venda, em centavos, já com o desconto do balcão */
    total: number;
    parts: ReceiptPart[];
    mode: 'drawer' | 'direct';
    date: Date;
    actor: { id: string | null; name: string };
    natureId?: string | null;
    subCategoryId?: string | null;
  },
) {
  let receivable = await tx.receivable.findFirst({
    where: {
      quotationId: input.quotationId,
      financialType: 'MAIN',
      status: { not: 'CANCELED' },
    },
    select: { id: true },
  });
  if (!receivable) {
    receivable = await tx.receivable.create({
      data: {
        companyId: input.companyId,
        clientId: input.clientId,
        quotationId: input.quotationId,
        description: `Venda ${input.reference}`,
        reference: input.reference,
        referenceDate: input.date,
        totalAmount: toReais(input.total),
        totalValue: toReais(input.total),
        installmentQty: 0,
        natureId: input.natureId ?? null,
        subCategoryId: input.subCategoryId ?? null,
      },
      select: { id: true },
    });
  } else {
    await tx.receivable.update({
      where: { id: receivable.id },
      data: {
        totalAmount: toReais(input.total),
        totalValue: toReais(input.total),
      },
    });
  }
  const existing = await tx.receivableInstallment.findMany({
    where: { receivableId: receivable.id },
    select: { id: true, status: true, installmentNumber: true },
  });
  let number = Math.max(0, ...existing.map((row) => row.installmentNumber));
  // O cadastro das formas do cartão parcelado: o intervalo dos vencimentos
  const splitIds = [
    ...new Set(
      input.parts
        .filter((part) => cardInstallmentsOf(part) > 1)
        .map((part) => part.paymentConditionId),
    ),
  ];
  const splitConditions = new Map(
    splitIds.length
      ? (
          await tx.paymentCondition.findMany({
            where: { id: { in: splitIds } },
            select: { id: true, name: true, dayInterval: true },
          })
        ).map((row) => [row.id, row])
      : [],
  );
  const notes: string[] = [];
  for (const part of input.parts) {
    const provisioned =
      (input.mode === 'direct' && part.method !== 'CASH') || !!part.provisioned;
    const qty = cardInstallmentsOf(part);
    const condition = splitConditions.get(part.paymentConditionId);
    const interval = cardIntervalOf(condition);
    for (const [index, amount] of splitCents(part.amount, qty).entries()) {
      const installment = await tx.receivableInstallment.create({
        data: {
          receivableId: receivable.id,
          installmentNumber: ++number,
          // Parcelado: uma parcela a cada intervalo da forma, a contar da
          // venda; à vista, o dia da venda
          dueDate:
            qty > 1 ? addDays(input.date, interval * (index + 1)) : input.date,
          amount: toReais(amount),
          paidAmount: toReais(amount),
          paymentConditionId: part.paymentConditionId,
          bankAccountId: part.bankAccountId ?? null,
          status: provisioned ? 'PROVISIONED' : 'PAID',
          ...(provisioned
            ? { provisionDate: input.date }
            : { paidDate: input.date }),
        },
        select: { id: true },
      });
      // Cobrar na hora: o dinheiro já está na conta Caixa
      if (input.mode === 'direct' && part.method === 'CASH') {
        await postMovement(tx, {
          bankAccountId: part.bankAccountId as string,
          type: 'INCOME',
          amount: toReais(amount),
          description: `Venda ${input.reference} · Dinheiro`,
          date: input.date,
          paymentConditionId: part.paymentConditionId,
          responsible: input.actor,
          natureId: input.natureId ?? null,
          subCategoryId: input.subCategoryId ?? null,
          receivableInstallmentId: installment.id,
        });
      }
    }
    if (qty > 1) {
      notes.push(
        await cardSplitNote(tx, {
          part,
          qty,
          method: condition?.name ?? METHOD_LABEL.CARD,
          date: input.date,
          provisioned,
        }),
      );
    }
  }
  // O que o sistema fez com o cartão parcelado fica escrito no título
  if (notes.length) {
    const title = await tx.receivable.findUnique({
      where: { id: receivable.id },
      select: { notes: true },
    });
    await tx.receivable.update({
      where: { id: receivable.id },
      data: {
        notes: notes.reduce(
          (text, note) => FinancialNotesUtil.appendNote(text, note, input.date),
          title?.notes ?? '',
        ),
      },
    });
  }
  // O que falta receber fica numa parcela só, que encolhe a cada recebimento
  const received = await tx.receivableInstallment.aggregate({
    where: {
      receivableId: receivable.id,
      status: { in: ['PAID', 'PROVISIONED'] },
    },
    _sum: { amount: true },
  });
  const remaining = Math.max(
    0,
    input.total - Math.round(received._sum.amount ?? 0),
  );
  const pending = existing.find((row) => row.status === 'PENDING');
  if (remaining > 0) {
    if (pending) {
      await tx.receivableInstallment.update({
        where: { id: pending.id },
        data: { amount: toReais(remaining) },
      });
    } else {
      await tx.receivableInstallment.create({
        data: {
          receivableId: receivable.id,
          installmentNumber: ++number,
          dueDate: input.date,
          amount: toReais(remaining),
          status: 'PENDING',
        },
      });
    }
  } else if (pending) {
    await tx.receivableInstallment.delete({ where: { id: pending.id } });
  }
  const count = await tx.receivableInstallment.count({
    where: { receivableId: receivable.id },
  });
  await tx.receivable.update({
    where: { id: receivable.id },
    data: {
      installmentQty: count,
      status: remaining > 0 ? 'PENDING' : 'PAID',
    },
  });
  return receivable.id;
}

/**
 * A nota das Observações do título para o cartão parcelado: em quantas
 * parcelas entrou, em que conta e quando cada uma vira paga.
 */
async function cardSplitNote(
  tx: Tx,
  input: {
    part: ReceiptPart;
    qty: number;
    method: string;
    date: Date;
    provisioned: boolean;
  },
) {
  const bankAccountId = input.part.bankAccountId ?? null;
  const account = bankAccountId
    ? await tx.bankAccount.findUnique({
        where: { id: bankAccountId },
        select: { name: true, kind: true },
      })
    : null;
  // "Compensar sozinho na data": só na regra que provisiona o recebimento,
  // em conta do tipo Banco ou Caixa (a mesma conta da rotina da madrugada)
  const auto =
    input.provisioned &&
    !!bankAccountId &&
    (account?.kind === 'BANK' || account?.kind === 'CASH') &&
    !!(await tx.bankAccountCashControl.findFirst({
      where: {
        bankAccountId,
        paymentConditionId: input.part.paymentConditionId,
        acceptIncomes: true,
        incomeType: 'PROVISION',
        autoCompensate: true,
      },
      select: { id: true },
    }));
  return counterCardNote({
    count: input.qty,
    amount: input.part.amount,
    method: input.method,
    account: account?.name ?? '',
    day: calendarDateBR(input.date),
    provisioned: input.provisioned,
    autoCompensate: auto,
  });
}
