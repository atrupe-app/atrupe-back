import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;
type Kind = 'receivable' | 'payable';

/**
 * "Ficou devendo" (Maicol, 31/12/2026): o cliente pagou R$ 80 de uma conta
 * de R$ 100. A parcela fica com os R$ 80 que foram pagos e os R$ 20 viram
 * uma parcela nova do mesmo título, em aberto e com o mesmo vencimento. O
 * total do título não muda, e as telas e os relatórios seguem como sempre:
 * uma parcela paga e uma em aberto.
 *
 * Valores em centavos, como as parcelas.
 */
export function splitValues(
  installment: { amount: number; additionalFee?: number | null },
  paid: number,
) {
  const amount = Math.round(installment.amount || 0);
  const fee = Math.round(installment.additionalFee || 0);
  const remainder = amount + fee - Math.round(paid);
  // O que ficou devendo sai primeiro do valor da parcela; do acréscimo, só
  // quando o que foi pago não chega nem a ele
  const remainderAmount = Math.min(remainder, amount);
  const remainderFee = remainder - remainderAmount;
  return {
    paid: {
      amount: amount - remainderAmount,
      additionalFee: fee - remainderFee,
    },
    remainder: { amount: remainderAmount, additionalFee: remainderFee },
  };
}

export type SplitResult = {
  /** O título da parcela */
  titleId: string;
  /** A parcela que foi dividida, e o que ela valia antes */
  installmentNumber: number;
  original: { amount: number; additionalFee: number | null };
  /** O que foi pago, em centavos */
  paid: number;
  /** A parcela nova, com o que ficou devendo (com o acréscimo) */
  remainderId: string;
  remainderNumber: number;
  remainder: number;
};

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const SELECT = {
  amount: true,
  additionalFee: true,
  dueDate: true,
  status: true,
  paymentConditionId: true,
  bankAccountId: true,
  installmentNumber: true,
} as const;

/**
 * Divide a parcela em aberto em duas: a que será baixada, com o valor pago,
 * e a nova, com o resto. Quem chama baixa a primeira em seguida; se a baixa
 * falhar, `undoSplit` devolve a parcela ao valor inteiro.
 */
export async function splitInstallment(
  tx: Tx,
  kind: Kind,
  installmentId: string,
  paid: number,
): Promise<SplitResult> {
  const row =
    kind === 'receivable'
      ? await tx.receivableInstallment
          .findUnique({
            where: { id: installmentId },
            select: { ...SELECT, receivableId: true },
          })
          .then((item) => item && { ...item, titleId: item.receivableId })
      : await tx.payableInstallment
          .findUnique({
            where: { id: installmentId },
            select: { ...SELECT, payableId: true },
          })
          .then((item) => item && { ...item, titleId: item.payableId });
  if (!row) throw new BadRequestException('Conta não encontrada');
  if (row.status !== 'PENDING' && row.status !== 'OVERDUE') {
    throw new BadRequestException('Esta conta já foi baixada ou cancelada');
  }
  const parts = splitValues(row, paid);
  const remainder = parts.remainder.amount + parts.remainder.additionalFee;
  if (!(paid > 0) || !(remainder > 0)) {
    throw new BadRequestException(
      'O valor pago precisa ser menor que o da conta para ficar valor devendo',
    );
  }
  // O acréscimo só é regravado quando a parcela tem um
  const paidData = {
    amount: parts.paid.amount,
    ...(row.additionalFee != null
      ? { additionalFee: parts.paid.additionalFee }
      : {}),
  };
  const remainderData = {
    dueDate: row.dueDate,
    amount: parts.remainder.amount,
    ...(parts.remainder.additionalFee > 0
      ? { additionalFee: parts.remainder.additionalFee }
      : {}),
    status: 'PENDING' as const,
    paymentConditionId: row.paymentConditionId,
    bankAccountId: row.bankAccountId,
  };
  let remainderId: string;
  let remainderNumber: number;
  if (kind === 'receivable') {
    const last = await tx.receivableInstallment.aggregate({
      where: { receivableId: row.titleId },
      _max: { installmentNumber: true },
    });
    remainderNumber =
      (last._max.installmentNumber ?? row.installmentNumber) + 1;
    await tx.receivableInstallment.update({
      where: { id: installmentId },
      data: paidData,
    });
    remainderId = (
      await tx.receivableInstallment.create({
        data: {
          ...remainderData,
          receivableId: row.titleId,
          installmentNumber: remainderNumber,
        },
        select: { id: true },
      })
    ).id;
  } else {
    const last = await tx.payableInstallment.aggregate({
      where: { payableId: row.titleId },
      _max: { installmentNumber: true },
    });
    remainderNumber =
      (last._max.installmentNumber ?? row.installmentNumber) + 1;
    await tx.payableInstallment.update({
      where: { id: installmentId },
      data: paidData,
    });
    remainderId = (
      await tx.payableInstallment.create({
        data: {
          ...remainderData,
          payableId: row.titleId,
          installmentNumber: remainderNumber,
        },
        select: { id: true },
      })
    ).id;
  }
  await recount(tx, kind, row.titleId);
  return {
    titleId: row.titleId,
    installmentNumber: row.installmentNumber,
    original: { amount: row.amount, additionalFee: row.additionalFee },
    paid: Math.round(paid),
    remainderId,
    remainderNumber,
    remainder,
  };
}

/** A quantidade de parcelas do título acompanha as parcelas que ele tem. */
async function recount(tx: Tx, kind: Kind, titleId: string) {
  if (kind === 'receivable') {
    await tx.receivable.update({
      where: { id: titleId },
      data: {
        installmentQty: await tx.receivableInstallment.count({
          where: { receivableId: titleId },
        }),
      },
    });
    return;
  }
  await tx.payable.update({
    where: { id: titleId },
    data: {
      installmentQty: await tx.payableInstallment.count({
        where: { payableId: titleId },
      }),
    },
  });
}

/**
 * A baixa não aconteceu: a parcela volta ao valor inteiro e a parcela nova,
 * que ninguém chegou a ver, sai.
 */
export async function undoSplit(
  tx: Tx,
  kind: Kind,
  installmentId: string,
  split: SplitResult,
) {
  const data = {
    amount: split.original.amount,
    additionalFee: split.original.additionalFee,
  };
  if (kind === 'receivable') {
    await tx.receivableInstallment.deleteMany({
      where: { id: split.remainderId, status: 'PENDING', paidAmount: null },
    });
    await tx.receivableInstallment.update({
      where: { id: installmentId },
      data,
    });
  } else {
    await tx.payableInstallment.deleteMany({
      where: { id: split.remainderId, status: 'PENDING', paidAmount: null },
    });
    await tx.payableInstallment.update({ where: { id: installmentId }, data });
  }
  await recount(tx, kind, split.titleId);
}

/** O histórico do título guarda o pagamento parcial, depois da baixa feita. */
export async function recordSplit(
  tx: Tx,
  kind: Kind,
  split: SplitResult,
  actor: { id: string | null; name: string },
) {
  // O histórico é assinado por um usuário: sem ele, não há registro
  if (!actor.id) return;
  const entry = {
    action: 'UPDATE_INSTALLMENTS',
    description: `Pagamento parcial pela conciliação: ${brl(split.paid)} na parcela ${split.installmentNumber}; ${brl(split.remainder)} continuam em aberto na parcela ${split.remainderNumber}`,
    metadata: {
      installmentNumber: split.installmentNumber,
      paidAmount: split.paid,
      remainderNumber: split.remainderNumber,
      remainderAmount: split.remainder,
    },
    createdBy: actor.id,
    createdByName: actor.name,
  };
  if (kind === 'receivable') {
    await tx.receivableHistory.create({
      data: { receivableId: split.titleId, ...entry },
    });
    return;
  }
  await tx.payableHistory.create({
    data: { payableId: split.titleId, ...entry },
  });
}
