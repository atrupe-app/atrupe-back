import { Injectable, BadRequestException } from '@nestjs/common';
import { CreateMethodDto } from './dto/create-method.dto';
import { UpdateMethodDto } from './dto/update-method.dto';
import { PrismaService } from 'nestjs-prisma';

@Injectable()
export class MethodService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateMethodDto) {
    // Verificar se o código já existe
    const existingMethod = await this.prisma.paymentMethod.findFirst({
      where: { code: dto.code },
    });

    if (existingMethod) {
      throw new BadRequestException(
        `Já existe uma forma de pagamento com o código '${dto.code}'.`,
      );
    }

    return this.prisma.paymentMethod.create({
      data: {
        ...dto,
      },
    });
  }

  async findAll(filter) {
    try {
      const page = +filter?.page || 1;
      const limit = +filter?.limit || 10;

      const where = {
        isActive: true,
      };

      const [total, data] = await Promise.all([
        this.prisma.paymentMethod.count({ where }),
        this.prisma.paymentMethod.findMany({
          where,
          take: limit,
          skip: (page - 1) * limit,
          orderBy: {
            name: 'asc',
          },
        }),
      ]);

      return {
        total,
        lastPage: Math.ceil(total / limit),
        data,
      };
    } catch (error) {
      console.error('Erro no findAll:', error);
      throw new Error('Error on find payment method');
    }
  }

  findOne(id: string) {
    return this.prisma.paymentMethod.findUnique({
      where: {
        id,
      },
    });
  }

  async update(id: string, updateMethodDto: UpdateMethodDto) {
    // Se estiver tentando atualizar o código, verificar se não há conflito
    if (updateMethodDto.code) {
      const existingMethod = await this.prisma.paymentMethod.findFirst({
        where: {
          code: updateMethodDto.code,
          id: { not: id }, // Excluir o próprio registro
        },
      });

      if (existingMethod) {
        throw new BadRequestException(
          `Já existe uma forma de pagamento com o código '${updateMethodDto.code}'.`,
        );
      }
    }

    return this.prisma.paymentMethod.update({
      where: {
        id,
      },
      data: {
        ...updateMethodDto,
      },
    });
  }

  async remove(id: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.paymentMethod.update({
          where: {
            id,
          },
          data: {
            isActive: false,
          },
        });

        return { message: 'Payment method removed successfully' };
      });
    } catch (error) {
      console.error(error);
      throw new BadRequestException(
        'Não foi possível excluir a forma de pagamento.',
      );
    }
  }
}
