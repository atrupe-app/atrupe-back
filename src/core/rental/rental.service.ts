import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { RentalAvailabilityDto, SaveRentalSettingsDto } from './rental.dto';
import { rentalPlan } from './rental-billing';
import { MONTHLY_FROM_DAYS, rentalReservations } from './rental-item';
import { dayOf, parseSpot, rentalDaysOf, rentalEnd } from './rental-product';

export const PRODUCT_NOT_FOUND = 'Produto não encontrado';
export const VARIATION_NOT_FOUND = 'Variação não encontrada';
export const QUOTATION_NOT_FOUND = 'Orçamento não encontrado';
export const NO_MONTHLY_RENTAL =
  'Este orçamento não tem locação com cobrança mensal';
export const ALREADY_BILLED =
  'O orçamento já foi aprovado: as parcelas estão em Contas a receber';

/**
 * A locação no cadastro do produto (área 14, LITE): os dias do período, o
 * bem único e os dados do ponto. Os períodos como variações ficam no
 * serviço das variações, com os dias de cada uma.
 */
@Injectable()
export class RentalService {
  constructor(private readonly prisma: PrismaService) {}

  private async productOf(companyId: string, id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, companyId },
      select: {
        id: true,
        structure: true,
        rentalDays: true,
        rentalSingle: true,
        rentalSpot: true,
        variations: {
          select: { id: true, name: true, rentalDays: true },
          orderBy: { position: 'asc' },
        },
      },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    return product;
  }

  async settings(companyId: string, id: string) {
    const product = await this.productOf(companyId, id);
    return {
      isRental: product.structure === 'RENTAL',
      days: product.rentalDays,
      single: product.rentalSingle,
      spot: parseSpot(product.rentalSpot),
      // Cada variação é um período (Diária, Bissemana, Mês)
      variations: product.variations.map((variation) => ({
        id: variation.id,
        name: variation.name,
        days: variation.rentalDays,
      })),
    };
  }

  async save(companyId: string, id: string, dto: SaveRentalSettingsDto) {
    const product = await this.productOf(companyId, id);
    const rows = dto.variations ?? [];
    const own = new Set(product.variations.map((variation) => variation.id));
    if (rows.some((row) => !own.has(row.id))) {
      throw new NotFoundException(VARIATION_NOT_FOUND);
    }
    const spot = dto.spot === undefined ? undefined : parseSpot(dto.spot);
    await this.prisma.$transaction([
      this.prisma.product.update({
        where: { id },
        data: {
          ...(dto.days !== undefined && { rentalDays: dto.days }),
          ...(dto.single !== undefined && { rentalSingle: dto.single }),
          ...(spot !== undefined && {
            rentalSpot: spot ?? Prisma.DbNull,
          }),
        },
      }),
      ...rows.map((row) =>
        this.prisma.productVariation.update({
          where: { id: row.id },
          data: { rentalDays: row.days ?? null },
        }),
      ),
    ]);
    return this.settings(companyId, id);
  }

  /**
   * O período do item no orçamento, antes de gravar: os dias, o fim, se
   * pode cobrar todo mês e o que já segura o bem. No bem único, qualquer
   * reserva que cruza o período é conflito; no que aceita várias locações
   * (peças, anúncios) a lista serve para o vendedor conferir.
   */
  async availability(
    companyId: string,
    id: string,
    dto: RentalAvailabilityDto,
  ) {
    const product = await this.productOf(companyId, id);
    if (
      dto.variationId &&
      !product.variations.some((item) => item.id === dto.variationId)
    ) {
      throw new NotFoundException(VARIATION_NOT_FOUND);
    }
    const days = rentalDaysOf(product, dto.variationId);
    const start = dto.start ? dayOf(new Date(dto.start)) : null;
    const end = start ? rentalEnd(start, days) : null;
    const reservations = await rentalReservations(this.prisma, {
      companyId,
      productId: id,
      exceptItemId: dto.itemId,
    });
    const overlapping = (item: { start: Date | null; end: Date | null }) =>
      !!start && !!end && !!item.start && !!item.end
        ? item.start <= end && item.end >= start
        : false;
    return {
      isRental: product.structure === 'RENTAL',
      days,
      start,
      end,
      single: product.rentalSingle,
      monthlyAllowed: days > MONTHLY_FROM_DAYS,
      spot: parseSpot(product.rentalSpot),
      // Só o bem único trava: o que cruza o período pedido
      conflicts: product.rentalSingle ? reservations.filter(overlapping) : [],
      reservations,
    };
  }

  /**
   * O plano de cobrança mensal do orçamento (LC-12): a locação longa em
   * parcelas mensais e os outros itens na entrada. Nulo quando nenhuma
   * locação cobra todo mês.
   */
  async billingPlan(companyId: string, quotationId: string) {
    const quotation = await this.prisma.quotation.findFirst({
      where: { id: quotationId, companyId },
      select: {
        status: true,
        totalValue: true,
        deliveryInfo: { select: { value: true } },
        quotationPayment: {
          select: {
            id: true,
            paymentConditionId: true,
            discountTotal: true,
            downPaymentDueDate: true,
            downPaymentConditionId: true,
            commission: { select: { type: true, totalCommission: true } },
          },
        },
        quotationProduct: {
          select: {
            id: true,
            description: true,
            totalValue: true,
            finalValue: true,
            addition: true,
            linesTotal: true,
            rentalStart: true,
            rentalDays: true,
            rentalMonthly: true,
            product: { select: { name: true } },
          },
        },
      },
    });
    if (!quotation) throw new NotFoundException(QUOTATION_NOT_FOUND);
    const payment = quotation.quotationPayment;
    // O que o cliente paga, como a geração das contas a receber confere
    const total =
      quotation.totalValue +
      (quotation.deliveryInfo?.value || 0) -
      (payment?.discountTotal || 0) +
      (payment?.commission?.type === 'ADD'
        ? payment.commission.totalCommission || 0
        : 0);
    const plan = rentalPlan(
      quotation.quotationProduct.map((item) => ({
        id: item.id,
        name: item.description || item.product?.name || 'Locação',
        value:
          (item.finalValue ?? item.totalValue ?? 0) +
          (item.addition || 0) +
          (item.linesTotal || 0),
        rentalStart: item.rentalStart,
        rentalDays: item.rentalDays,
        rentalMonthly: item.rentalMonthly,
      })),
      Math.round(total),
    );
    return { quotation, payment, plan };
  }

  async plan(companyId: string, quotationId: string) {
    const { plan } = await this.billingPlan(companyId, quotationId);
    return { plan };
  }

  /**
   * Grava o plano na condição de pagamento do orçamento: a entrada e as
   * parcelas mensais, na forma de pagamento que o orçamento já tem. A
   * aprovação gera as contas a receber a partir delas, como em toda venda.
   */
  async applyPlan(companyId: string, quotationId: string, now = new Date()) {
    const { quotation, payment, plan } = await this.billingPlan(
      companyId,
      quotationId,
    );
    if (
      quotation.status === 'APPROVED' ||
      quotation.status === 'PENDING_PAYMENT'
    ) {
      throw new BadRequestException(ALREADY_BILLED);
    }
    if (!plan) throw new BadRequestException(NO_MONTHLY_RENTAL);
    if (!payment) {
      throw new BadRequestException(
        'Escolha a forma de pagamento do orçamento antes de gerar as parcelas da locação.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.quotationInstallment.deleteMany({
        where: { quotationPaymentId: payment.id },
      });
      await tx.quotationInstallment.createMany({
        data: plan.installments.map((installment) => ({
          quotationPaymentId: payment.id,
          dueDate: installment.dueDate,
          value: installment.amount,
          additionalFee: 0,
          paymentConditionId: payment.paymentConditionId,
        })),
      });
      await tx.quotationPayment.update({
        where: { id: payment.id },
        data: {
          installmentQty: plan.installments.length,
          mainAdditionalFee: 0,
          downPayment: plan.downPayment,
          downPaymentAdditionalFee: 0,
          downPaymentDueDate: plan.downPayment
            ? (payment.downPaymentDueDate ?? dayOf(now))
            : null,
          downPaymentConditionId: plan.downPayment
            ? (payment.downPaymentConditionId ?? payment.paymentConditionId)
            : null,
        },
      });
    });
    return { plan };
  }
}
