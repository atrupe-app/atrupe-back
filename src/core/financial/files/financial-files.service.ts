import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import {
  ATTACHMENT_MAX_BYTES,
  nameOf,
} from '../../production/production-task.service';
import {
  ProductionFilesService,
  refusalOf,
} from '../../production/storage/production-files.service';
import { ProductionStorageService } from '../../production/storage/production-storage.service';
import {
  claimStorageKey,
  discardUnregistered,
  isStorageKeyOf,
  KEY_ALREADY_SAVED,
  newStorageKey,
  storageKeyRegistered,
} from '../../production/storage/storage-key';

export const ENTRY_NOT_FOUND = 'Lançamento não encontrado';

export type FinancialKind = 'payable' | 'receivable';

type User = { userId?: string; companyId: string; name?: string };

type Upload = {
  originalname: string;
  mimetype?: string;
  size: number;
  buffer: Buffer;
};

/**
 * Os arquivos do financeiro (ARQ-1; Maicol, 27 e 28/11/2026): boleto, nota e
 * comprovante anexados à conta a pagar ou a receber, com quem subiu e
 * quando. Usa o armazenamento e as regras dos arquivos da O.S.: até 20 MB
 * por arquivo, dentro do espaço dos arquivos da empresa. Diferente da O.S.,
 * não entra na limpeza do espaço: documento do financeiro fica.
 */
@Injectable()
export class FinancialFilesService {
  private readonly logger = new Logger(FinancialFilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: ProductionFilesService,
    private readonly storage: ProductionStorageService,
  ) {}

  /** O lançamento da empresa; sem ele, "não encontrado". */
  private async entry(user: User, kind: FinancialKind, id: string) {
    const where = { id, companyId: user.companyId };
    const row =
      kind === 'payable'
        ? await this.prisma.payable.findFirst({ where, select: { id: true } })
        : await this.prisma.receivable.findFirst({
            where,
            select: { id: true },
          });
    if (!row) throw new NotFoundException(ENTRY_NOT_FOUND);
    return row;
  }

  private kindOf = (kind: FinancialKind) =>
    kind === 'payable' ? 'PAYABLE' : 'RECEIVABLE';

  private async uploaderName(user: User) {
    if (user.name) return user.name;
    const row = user.userId
      ? await this.prisma.user.findUnique({
          where: { id: user.userId },
          select: { name: true },
        })
      : null;
    return row?.name || 'Usuário';
  }

  async list(user: User, kind: FinancialKind, id: string) {
    await this.entry(user, kind, id);
    const rows = await this.prisma.financialFile.findMany({
      where: { kind: this.kindOf(kind), entryId: id },
      orderBy: { uploadedAt: 'desc' },
    });
    const now = new Date();
    const storage = await this.files.summary(
      user.companyId,
      this.storage.configured(),
    );
    return {
      storage,
      files: rows.map((row) => ({
        id: row.id,
        fileName: row.fileName,
        size: row.size,
        mime: row.mime,
        uploadedBy: row.uploadedBy,
        uploadedAt: row.uploadedAt.toISOString(),
        url: this.storage.signedUrl(row.storageKey, now),
      })),
    };
  }

  private folderOf(user: User, kind: FinancialKind, id: string) {
    return `financial/${user.companyId}/${kind}/${id}`;
  }

  private async create(
    user: User,
    kind: FinancialKind,
    id: string,
    file: { fileName: string; mime: string; size: number; storageKey: string },
  ) {
    const uploadedBy = await this.uploaderName(user);
    await this.prisma.$transaction(async (tx) => {
      await claimStorageKey(tx, file.storageKey);
      await tx.financialFile.create({
        data: {
          companyId: user.companyId,
          kind: this.kindOf(kind),
          entryId: id,
          ...file,
          uploadedById: user.userId ?? null,
          uploadedBy,
        },
      });
    });
    return this.list(user, kind, id);
  }

  /** O arquivo pelo servidor (até 20 MB). */
  async add(user: User, kind: FinancialKind, id: string, upload?: Upload) {
    await this.entry(user, kind, id);
    if (!upload?.originalname || !upload.buffer?.length) {
      throw new BadRequestException('Escolha o arquivo');
    }
    if (upload.size > ATTACHMENT_MAX_BYTES) {
      throw new BadRequestException('O arquivo passa de 20 MB');
    }
    const name = nameOf(upload.originalname);
    const summary = await this.files.summary(user.companyId, false);
    this.files.assertFits(summary, upload.size);
    // O tipo sai da extensão, como no envio direto: o que o navegador manda
    // (text/html num .pdf) abriria como página no link assinado
    const mime = name.mime;
    const key = newStorageKey(this.folderOf(user, kind, id), name.safeName);
    await this.storage.put(key, upload.buffer, mime);
    return this.create(user, kind, id, {
      fileName: name.fileName,
      mime,
      size: upload.size,
      storageKey: key,
    });
  }

  /** O link para o navegador enviar direto ao armazenamento. */
  async uploadLink(
    user: User,
    kind: FinancialKind,
    id: string,
    dto: { fileName: string; size: number },
  ) {
    await this.entry(user, kind, id);
    const name = nameOf(dto.fileName);
    this.files.assertFits(
      await this.files.summary(user.companyId, this.storage.configured()),
      dto.size,
    );
    const key = newStorageKey(this.folderOf(user, kind, id), name.safeName);
    return {
      key,
      url: this.storage.uploadUrl(key, dto.size, name.mime),
      mime: name.mime,
    };
  }

  /** O arquivo que o navegador enviou: confere a chave, o tamanho e o espaço. */
  async addDirect(
    user: User,
    kind: FinancialKind,
    id: string,
    dto: { key: string; fileName: string },
  ) {
    await this.entry(user, kind, id);
    const name = nameOf(dto.fileName);
    if (
      !isStorageKeyOf(dto.key, this.folderOf(user, kind, id), name.safeName)
    ) {
      throw new BadRequestException(
        'Arquivo inválido para este lançamento. Envie de novo.',
      );
    }
    if (await storageKeyRegistered(this.prisma, dto.key)) {
      throw new ConflictException(KEY_ALREADY_SAVED);
    }
    const size = await this.storage.sizeOf(dto.key);
    if (size === null) {
      throw new BadRequestException(
        'O arquivo não chegou ao armazenamento. Envie de novo.',
      );
    }
    const summary = await this.files.summary(
      user.companyId,
      this.storage.configured(),
    );
    const refusal = refusalOf(summary, size);
    if (refusal) {
      await discardUnregistered(this.prisma, dto.key, (key) =>
        this.storage.remove(key),
      );
      throw new UnprocessableEntityException(refusal);
    }
    return this.create(user, kind, id, {
      fileName: name.fileName,
      mime: name.mime,
      size,
      storageKey: dto.key,
    });
  }

  async remove(user: User, kind: FinancialKind, id: string, fileId: string) {
    await this.entry(user, kind, id);
    const row = await this.prisma.financialFile.findFirst({
      where: { id: fileId, kind: this.kindOf(kind), entryId: id },
      select: { id: true, storageKey: true },
    });
    if (!row) throw new NotFoundException('Arquivo não encontrado');
    await this.prisma.financialFile.delete({ where: { id: row.id } });
    if (!(await storageKeyRegistered(this.prisma, row.storageKey))) {
      await this.storage
        .remove(row.storageKey)
        .catch((error) =>
          this.logger.warn(
            `Arquivo não apagado (${row.storageKey}): ${error.message}`,
          ),
        );
    }
    return this.list(user, kind, id);
  }
}
