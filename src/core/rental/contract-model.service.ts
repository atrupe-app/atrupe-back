import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { SaveContractModelDto } from './contract-model.dto';
import { ContractClause, DEFAULT_CONTRACT_MODELS } from './contract-models';

export const MODEL_NOT_FOUND = 'Modelo de contrato não encontrado';
export const LAST_MODEL =
  'A empresa precisa de pelo menos um modelo de contrato';

const clausesOf = (value: unknown): ContractClause[] =>
  Array.isArray(value)
    ? value
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({
          title: String((item as ContractClause).title ?? '').trim(),
          text: String((item as ContractClause).text ?? '').trim(),
        }))
    : [];

const asJson = (clauses: ContractClause[]) =>
  clauses as unknown as Prisma.InputJsonValue;

/**
 * Os modelos do contrato de locação (LC-15): as cláusulas que valem para
 * todos os contratos do modelo. As partes, o bem, o período, os valores e
 * as parcelas saem do orçamento.
 */
@Injectable()
export class ContractModelService {
  constructor(private readonly prisma: PrismaService) {}

  private rows(companyId: string) {
    return this.prisma.rentalContractModel.findMany({
      where: { companyId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** A lista; na primeira vez, os dois modelos padrão nascem aqui. */
  async list(companyId: string) {
    let rows = await this.rows(companyId);
    if (!rows.length) {
      // Duas primeiras leituras ao mesmo tempo (o contrato em duas abas) não
      // criam os padrões duas vezes: a segunda espera e conta de novo
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`rental-models:${companyId}`}))`;
        const count = await tx.rentalContractModel.count({
          where: { companyId },
        });
        if (count) return;
        await tx.rentalContractModel.createMany({
          data: DEFAULT_CONTRACT_MODELS.map((model, position) => ({
            companyId,
            name: model.name,
            clauses: asJson(model.clauses),
            position,
          })),
        });
      });
      rows = await this.rows(companyId);
    }
    return {
      data: rows.map((row) => ({
        id: row.id,
        name: row.name,
        clauses: clausesOf(row.clauses),
      })),
    };
  }

  async create(companyId: string, dto: SaveContractModelDto) {
    const name = (dto.name ?? '').trim();
    if (!name) throw new BadRequestException('Dê um nome ao modelo');
    const position = await this.prisma.rentalContractModel.count({
      where: { companyId },
    });
    await this.prisma.rentalContractModel.create({
      data: {
        companyId,
        name,
        clauses: asJson(clausesOf(dto.clauses ?? [])),
        position,
      },
    });
    return this.list(companyId);
  }

  private async find(companyId: string, id: string) {
    const model = await this.prisma.rentalContractModel.findFirst({
      where: { id, companyId },
      select: { id: true },
    });
    if (!model) throw new NotFoundException(MODEL_NOT_FOUND);
    return model;
  }

  async update(companyId: string, id: string, dto: SaveContractModelDto) {
    await this.find(companyId, id);
    const name = dto.name?.trim();
    if (dto.name !== undefined && !name) {
      throw new BadRequestException('Dê um nome ao modelo');
    }
    await this.prisma.rentalContractModel.update({
      where: { id },
      data: {
        ...(name && { name }),
        ...(dto.clauses !== undefined && {
          clauses: asJson(clausesOf(dto.clauses)),
        }),
      },
    });
    return this.list(companyId);
  }

  async remove(companyId: string, id: string) {
    await this.find(companyId, id);
    const count = await this.prisma.rentalContractModel.count({
      where: { companyId },
    });
    if (count <= 1) throw new BadRequestException(LAST_MODEL);
    await this.prisma.rentalContractModel.delete({ where: { id } });
    return this.list(companyId);
  }
}
