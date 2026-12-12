import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';

/**
 * O UserContract criado pelo "JIT Fallback" de getAcceptedContract não é um
 * aceite. Ele guarda a data da assinatura, reconstituída para quem contratou
 * antes do registro, e por isso fica fora do histórico.
 */
const JIT_FALLBACK = '(JIT Fallback)';

/** Uma versão do contrato, com o número que as pessoas conhecem ("1.2"). */
export type ContractVersionRef = {
  id: string;
  name: string;
  version: number;
  label: string;
};

export type ContractHistoryEntry = {
  id: string;
  /**
   * ACCEPTANCE: o registro jurídico (contract_acceptances).
   * EARLY: o aceite gravado antes dele (user_contracts, até 22/09/2026).
   * UPDATE: o aceite de uma atualização sem contrato anexado.
   */
  kind: 'ACCEPTANCE' | 'EARLY' | 'UPDATE';
  /** O contexto do registro jurídico: NEW_CONTRACT, VERSION_UPDATE… */
  context: string | null;
  at: Date;
  contract: ContractVersionRef | null;
  acceptedBy: { name: string; email: string | null } | null;
  /** A atualização (novidade) aceita junto, pela caixa de aviso. */
  update: {
    id: string;
    title: string;
    version: string | null;
    movesToNewVersion: boolean;
  } | null;
  ipAddress: string | null;
  /** Só no detalhado (Super Admin). */
  userAgent?: string | null;
  termsSha256?: string | null;
  contractor?: { type: string; name: string; document: string } | null;
};

export type ContractHistory = {
  /** Do mais antigo ao mais novo. */
  entries: ContractHistoryEntry[];
  /**
   * O primeiro contrato tem aceite registrado: o primeiro aceite com contrato
   * não é uma atualização (quem atualiza já tinha um contrato antes).
   */
  initialRecorded: boolean;
  /** A primeira assinatura paga da empresa neste sistema. */
  subscriptionSince: Date | null;
  /** A carga do sistema anterior concluída: a empresa é cliente antiga. */
  legacyImportAt: Date | null;
  /** A versão do contrato em vigor hoje. */
  current: ContractVersionRef | null;
};

/**
 * "Contrato de Licença de Uso e Assinatura — versão 1.2" dá "1.2". A
 * primeira versão (de 08/10/2025) não traz o número no nome: é a 1.0.
 */
export function versionLabel(
  name: string | null | undefined,
  version: number,
): string {
  const match = /vers[aã]o\s+(\d+(?:\.\d+)*)/i.exec(name ?? '');
  if (match) return match[1];
  return version === 1 ? '1.0' : String(version);
}

const versionRef = (contract: {
  id: string;
  name: string;
  version: number;
}): ContractVersionRef => ({
  id: contract.id,
  name: contract.name,
  version: contract.version,
  label: versionLabel(contract.name, contract.version),
});

const CONTRACT_SELECT = { id: true, name: true, version: true } as const;

/**
 * O histórico do contrato de uma empresa (12/12/2026), na conta do assinante
 * e nos dados do cliente no Super Admin. Ele reúne:
 *
 * - os aceites do registro jurídico, em qualquer contexto. A contratação ou a
 *   regularização é o aceite do primeiro contrato. A atualização aceita na
 *   caixa de aviso (VERSION_UPDATE) vem com a novidade e diz se ela levou a
 *   empresa ao beta. Há ainda a mudança de plano, os complementos e a
 *   titularidade;
 * - o aceite gravado antes desse registro (user_contracts), para a versão
 *   que não tem o registro jurídico;
 * - o aceite de uma atualização sem contrato anexado.
 *
 * Para a empresa sem o aceite do primeiro contrato registrado, vão a data da
 * primeira assinatura paga e a da carga do sistema anterior.
 */
@Injectable()
export class ContractHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async history(
    companyId: string,
    options: { detailed?: boolean } = {},
  ): Promise<ContractHistory> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!company) throw new NotFoundException('Empresa não encontrada');

    const [
      acceptances,
      updates,
      employees,
      firstSubscription,
      legacyImport,
      current,
    ] = await Promise.all([
      this.prisma.contractAcceptance.findMany({
        where: { companyId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          createdAt: true,
          context: true,
          contractId: true,
          acceptedByName: true,
          acceptedByEmail: true,
          ipAddress: true,
          userAgent: true,
          termsSha256: true,
          contractorType: true,
          contractorName: true,
          contractorDocument: true,
          contract: { select: CONTRACT_SELECT },
        },
      }),
      this.prisma.releaseNoteAcceptance.findMany({
        where: { companyId },
        orderBy: { acceptedAt: 'asc' },
        select: {
          id: true,
          acceptedAt: true,
          userName: true,
          userEmail: true,
          ipAddress: true,
          userAgent: true,
          contractAcceptanceId: true,
          releaseNote: {
            select: {
              id: true,
              title: true,
              version: true,
              movesToNewVersion: true,
            },
          },
        },
      }),
      this.prisma.employee.findMany({
        where: { companyId, userId: { not: null } },
        select: { userId: true },
      }),
      this.prisma.subscription.findFirst({
        where: { companyId, plan: { planType: { not: 'TRIAL' } } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.prisma.migrationRun.findFirst({
        where: { companyId, dryRun: false, status: 'COMPLETED' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true, finishedAt: true },
      }),
      this.prisma.contract.findFirst({
        orderBy: { version: 'desc' },
        select: CONTRACT_SELECT,
      }),
    ]);

    const early = await this.earlyAcceptances(
      employees.map((employee) => employee.userId as string),
      acceptances.map((acceptance) => acceptance.contractId),
    );

    const updateOf = new Map(
      updates
        .filter((update) => update.contractAcceptanceId)
        .map((update) => [update.contractAcceptanceId as string, update]),
    );
    const updateRef = (update: (typeof updates)[number]) => ({
      id: update.releaseNote.id,
      title: update.releaseNote.title,
      version: update.releaseNote.version,
      movesToNewVersion: update.releaseNote.movesToNewVersion,
    });
    const detailed = options.detailed === true;

    const entries: ContractHistoryEntry[] = [
      ...acceptances.map((acceptance): ContractHistoryEntry => {
        const update = updateOf.get(acceptance.id);
        return {
          id: acceptance.id,
          kind: 'ACCEPTANCE',
          context: acceptance.context,
          at: acceptance.createdAt,
          contract: versionRef(acceptance.contract),
          acceptedBy: {
            name: acceptance.acceptedByName,
            email: acceptance.acceptedByEmail,
          },
          update: update ? updateRef(update) : null,
          ipAddress: acceptance.ipAddress,
          ...(detailed
            ? {
                userAgent: acceptance.userAgent,
                termsSha256: acceptance.termsSha256,
                contractor: {
                  type: acceptance.contractorType,
                  name: acceptance.contractorName,
                  document: acceptance.contractorDocument,
                },
              }
            : {}),
        };
      }),
      ...early.map(
        (record): ContractHistoryEntry => ({
          id: record.id,
          kind: 'EARLY',
          context: null,
          at: record.acceptedAt,
          contract: versionRef(record.contract),
          acceptedBy: { name: record.user.name, email: record.user.email },
          update: null,
          ipAddress: record.ipAddress,
          ...(detailed ? { userAgent: record.userAgent } : {}),
        }),
      ),
      ...updates
        .filter((update) => !update.contractAcceptanceId)
        .map(
          (update): ContractHistoryEntry => ({
            id: update.id,
            kind: 'UPDATE',
            context: null,
            at: update.acceptedAt,
            contract: null,
            acceptedBy: { name: update.userName, email: update.userEmail },
            update: updateRef(update),
            ipAddress: update.ipAddress,
            ...(detailed ? { userAgent: update.userAgent } : {}),
          }),
        ),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());

    const firstWithContract = entries.find((entry) => entry.contract);
    return {
      entries,
      initialRecorded:
        !!firstWithContract && firstWithContract.context !== 'VERSION_UPDATE',
      subscriptionSince: firstSubscription?.createdAt ?? null,
      legacyImportAt: legacyImport
        ? (legacyImport.finishedAt ?? legacyImport.createdAt)
        : null,
      current: current ? versionRef(current) : null,
    };
  }

  /**
   * O texto de uma versão do contrato, para ler o que foi aceito. O texto do
   * contrato não é sigiloso: a contratação o mostra a qualquer pessoa logada.
   */
  async version(id: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id },
      select: { ...CONTRACT_SELECT, contentUrl: true },
    });
    if (!contract)
      throw new NotFoundException('Versão do contrato não encontrada');
    return { ...versionRef(contract), html: contract.contentUrl ?? '' };
  }

  /**
   * Os aceites gravados antes do registro jurídico, pelos usuários da
   * empresa: um por versão (o primeiro), só das versões sem registro
   * jurídico, e sem os reconstituídos pelo "JIT Fallback".
   */
  private async earlyAcceptances(userIds: string[], formalIds: string[]) {
    if (!userIds.length) return [];
    const records = await this.prisma.userContract.findMany({
      where: {
        userId: { in: userIds },
        ...(formalIds.length ? { contractId: { notIn: formalIds } } : {}),
      },
      orderBy: { acceptedAt: 'asc' },
      select: {
        id: true,
        acceptedAt: true,
        ipAddress: true,
        userAgent: true,
        contractId: true,
        contract: { select: CONTRACT_SELECT },
        user: { select: { name: true, email: true } },
      },
    });
    const seen = new Set<string>();
    return records.filter((record) => {
      if (record.userAgent?.endsWith(JIT_FALLBACK)) return false;
      if (seen.has(record.contractId)) return false;
      seen.add(record.contractId);
      return true;
    });
  }
}
