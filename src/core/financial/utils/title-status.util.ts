import { OrderStatus, PaymentStatus } from '@prisma/client';

/** A parcela que outra baixa pegou antes (a tela estava desatualizada). */
export const INSTALLMENT_NOT_OPEN =
  'Esta parcela não está mais em aberto. Atualize a tela e tente de novo.';

/**
 * A parcela que já não espera a compensação: foi compensada antes (por outra
 * pessoa, pela conciliação ou pela opção "Compensar sozinho na data"), ou a
 * baixa dela foi desfeita.
 */
export const INSTALLMENT_NOT_PROVISIONED =
  'Esta parcela não está mais provisionada: ela já foi compensada, ou a baixa foi desfeita. Atualize a tela.';

type ParcelaComPagamento = {
  status: PaymentStatus | string;
  paidAmount?: number | null;
};

/**
 * Parcelas com pagamento registrado: recebidas, provisionadas ou com valor
 * baixado. Cancelar um titulo que tem uma dessas apagaria do financeiro
 * dinheiro que ja entrou (ou saiu) e continua no caixa — o certo e desfazer
 * o pagamento primeiro.
 */
export function parcelasComPagamento<T extends ParcelaComPagamento>(
  installments: T[],
): T[] {
  return (installments ?? []).filter(
    (parcela) =>
      (parcela.paidAmount ?? 0) > 0 ||
      parcela.status === PaymentStatus.PAID ||
      parcela.status === PaymentStatus.PROVISIONED,
  );
}

/**
 * Status do título a partir do status das suas parcelas.
 *
 * Uma parcela cancelada não cancela o título: só quando TODAS estão
 * canceladas. A regra anterior fazia `hasCancelled` ganhar de tudo, então
 * cancelar uma parcela marcava a venda inteira como cancelada enquanto as
 * outras seguiam em aberto. O título sumia do relatório financeiro (que
 * exclui cancelados) e a cobrança ficava invisível, sem nem motivo de
 * cancelamento gravado.
 *
 * Devolve `null` quando as parcelas não determinam um status (ex.: só
 * provisionadas), para quem chama manter o tratamento que já tinha.
 */
export function resolveTitleStatus(
  statuses: (PaymentStatus | string)[],
): PaymentStatus | null {
  if (!statuses?.length) return null;

  const ativas = statuses.filter((status) => status !== PaymentStatus.CANCELED);

  if (ativas.length === 0) return PaymentStatus.CANCELED;
  if (ativas.some((status) => status === PaymentStatus.PENDING)) {
    return PaymentStatus.PENDING;
  }
  if (ativas.every((status) => status === PaymentStatus.PAID)) {
    return PaymentStatus.PAID;
  }

  return null;
}

/** O que é preciso ler do título para saber se ele caiu junto com a O.S. */
type TituloDaVenda = {
  cancelReason: string | null;
  quotation: { order: { status: OrderStatus } | null } | null;
};

/**
 * Status da parcela depois de desfeito o pagamento dela.
 *
 * Cancelar a O.S. mantém paga a parcela já recebida e grava o motivo no
 * título (ALT-7). Desfeito o pagamento, não sobra venda para receber: a
 * parcela é cancelada. Devolvê-la a PENDING deixava em aberto, e depois em
 * atraso, a conta de uma O.S. que não existe mais.
 *
 * O motivo separa esse título do que alguém reativou depois do cancelamento
 * ("Desfazer cancelamento" apaga o motivo): ali a conta continua valendo, e
 * desfazer o pagamento só reabre a parcela.
 */
export function resolveStatusAfterUndo(
  titulo: TituloDaVenda | null | undefined,
): PaymentStatus {
  const canceladoComAOrdem =
    titulo?.quotation?.order?.status === OrderStatus.CANCELED &&
    !!titulo.cancelReason;

  return canceladoComAOrdem ? PaymentStatus.CANCELED : PaymentStatus.PENDING;
}
