import { Prisma } from '@prisma/client';
import type { CompanyThemeDto } from './dto/create-company.dto';

/**
 * A cor da marca para gravar na empresa (02/12/2026). Sem o campo, não mexe;
 * com null, apaga a cor salva (o front manda null ao voltar à cor padrão).
 * Grava só as quatro entradas, num objeto simples, e nunca a instância do DTO.
 */
export function companyThemeData(
  theme: CompanyThemeDto | null | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull | undefined {
  if (theme === undefined) return undefined;
  if (theme === null) return Prisma.DbNull;
  return {
    engine: theme.engine,
    brand: theme.brand,
    accent: theme.accent ?? null,
    background: theme.background,
  };
}
