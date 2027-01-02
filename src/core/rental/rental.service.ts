import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { RentalAvailabilityDto, SaveRentalSettingsDto } from './rental.dto';
import { ongoingRentals, rentalReservations } from './rental-item';
import { dayOf, parseSpot, rentalDaysOf, rentalEnd } from './rental-product';

export const PRODUCT_NOT_FOUND = 'Produto não encontrado';
export const VARIATION_NOT_FOUND = 'Variação não encontrada';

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
   * O período do item no orçamento, antes de gravar: os dias, o fim e o
   * que já segura o bem. No bem único, qualquer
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
    // O conflito é procurado no período pedido, também no início que já
    // passou: a lista de cima só tem o que ainda não terminou
    const conflicts =
      product.rentalSingle && start && end
        ? await rentalReservations(this.prisma, {
            companyId,
            productId: id,
            start,
            end,
            exceptItemId: dto.itemId,
          })
        : [];
    return {
      isRental: product.structure === 'RENTAL',
      days,
      start,
      end,
      single: product.rentalSingle,
      spot: parseSpot(product.rentalSpot),
      // Só o bem único trava: o que cruza o período pedido
      conflicts,
      reservations,
    };
  }

  /** As locações em andamento, para acompanhar o vencimento e renovar. */
  async ongoing(companyId: string, sellerId?: string) {
    return { data: await ongoingRentals(this.prisma, { companyId, sellerId }) };
  }
}
