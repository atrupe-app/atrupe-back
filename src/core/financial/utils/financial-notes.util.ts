import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  toProjectDateKey,
  toProjectTimeKey,
} from '../../fiscal/utils/project-date.util';

const CHANGE_REASON_LABELS: Record<string, string> = {
  CORRECAO: 'Correção de valor',
  DESCONTO: 'Desconto',
  JUROS: 'Juros / Multa / Mora',
  OUTROS: 'Outros',
};

export class FinancialNotesUtil {
  static formatChangeReason(reason: string): string {
    return CHANGE_REASON_LABELS[reason] ?? reason;
  }

  /**
   * Formata um valor em centavos para o formato de moeda brasileira
   * @param cents - Valor em centavos (ex: 66389 = R$ 663,89)
   * @returns String formatada (ex: "R$ 663,89")
   */
  private static formatCurrency(cents: number): string {
    return (cents / 100).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  /**
   * Adiciona uma nova nota ao campo notes, preservando o conteúdo anterior
   * @param currentNotes - Notas atuais
   * @param newNote - Nova nota a ser adicionada
   * @returns String com as notas atualizadas
   */
  static appendNote(
    currentNotes: string | null,
    newNote: string,
    now = new Date(),
  ): string {
    if (!newNote || newNote.trim() === '') {
      return currentNotes || '';
    }

    // A data e a hora no fuso da operação (01/01/2027): o servidor roda em
    // UTC, e a nota escrita às 21h30 saía com o dia seguinte, às 00h30
    const [year, month, day] = toProjectDateKey(now).split('-');
    const timestamp = `${day}/${month}/${year} às ${toProjectTimeKey(now)}`;
    const formattedNote = `[${timestamp}] ${newNote}`;

    if (!currentNotes || currentNotes.trim() === '') {
      return formattedNote;
    }

    return `${currentNotes}\n${formattedNote}`;
  }

  /**
   * Gera nota para alteração de valor total
   */
  static generateTotalAmountChangeNote(
    oldAmount: number,
    newAmount: number,
  ): string {
    const difference = newAmount - oldAmount;
    const diffText =
      difference > 0
        ? `acréscimo de ${this.formatCurrency(difference)}`
        : `redução de ${this.formatCurrency(Math.abs(difference))}`;

    return `Valor total alterado de ${this.formatCurrency(oldAmount)} para ${this.formatCurrency(newAmount)} (${diffText})`;
  }

  /**
   * Gera nota para alteração de data de referência
   */
  static generateReferenceDateChangeNote(oldDate: Date, newDate: Date): string {
    const oldFormatted = format(new Date(oldDate), 'dd/MM/yyyy', {
      locale: ptBR,
    });
    const newFormatted = format(new Date(newDate), 'dd/MM/yyyy', {
      locale: ptBR,
    });
    return `Data de referência alterada de ${oldFormatted} para ${newFormatted}`;
  }

  /**
   * Gera nota para alterações em parcelas (apenas adições e remoções)
   * Modificações individuais são registradas separadamente
   */
  static generateInstallmentChangesNote(
    addedCount: number,
    removedCount: number,
  ): string {
    const changes: string[] = [];

    if (addedCount > 0) {
      changes.push(`${addedCount} parcela(s) adicionada(s)`);
    }
    if (removedCount > 0) {
      changes.push(`${removedCount} parcela(s) removida(s)`);
    }

    if (changes.length === 0) return '';

    return `Parcelas alteradas: ${changes.join(', ')}`;
  }

  /**
   * Gera nota para alteração de valor de parcela individual
   */
  static generateInstallmentValueChangeNote(
    installmentNumber: number,
    oldAmount: number,
    newAmount: number,
  ): string {
    const difference = newAmount - oldAmount;
    const diffText =
      difference > 0
        ? `acréscimo de ${this.formatCurrency(difference)}`
        : `redução de ${this.formatCurrency(Math.abs(difference))}`;

    return `Parcela ${installmentNumber}: valor alterado de ${this.formatCurrency(oldAmount)} para ${this.formatCurrency(newAmount)} (${diffText})`;
  }

  /**
   * Gera nota para alteração de data de vencimento de parcela
   */
  static generateInstallmentDueDateChangeNote(
    installmentNumber: number,
    oldDate: Date,
    newDate: Date,
  ): string {
    const oldFormatted = format(new Date(oldDate), 'dd/MM/yyyy', {
      locale: ptBR,
    });
    const newFormatted = format(new Date(newDate), 'dd/MM/yyyy', {
      locale: ptBR,
    });
    return `Parcela ${installmentNumber}: vencimento alterado de ${oldFormatted} para ${newFormatted}`;
  }

  /**
   * Gera nota para múltiplas alterações
   */
  static generateMultipleChangesNote(changes: string[]): string {
    if (changes.length === 0) return '';
    if (changes.length === 1) return changes[0];

    return `Múltiplas alterações realizadas:\n  - ${changes.join('\n  - ')}`;
  }
}
