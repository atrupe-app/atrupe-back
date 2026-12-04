#!/usr/bin/env node
/**
 * Cria (ou ajusta) um usuário do Super Admin, com o nível: Dono (OWNER) ou
 * Equipe (STAFF). Um usuário por pessoa, sem login compartilhado
 * (super-admin-atendimentos-e-usuarios.md §B, 03/12/2026).
 *
 * - Usuário novo: cria com a senha dada (ou uma gerada, impressa uma vez),
 *   liga ao cargo "Administrador do Sistema" da empresa "Sistema Atrupe"
 *   (os mesmos do seed) e marca o nível.
 * - Usuário que já existe: só liga ao Super Admin e ajusta o nível; a senha
 *   não muda, a não ser com --password.
 *
 * É idempotente.
 *
 * Uso:
 *   npm run superadmin:create -- --email maicol@atrupe.com.br --name "Maicol" --role OWNER
 *   npm run superadmin:create -- --email suporte@atrupe.com.br --name "Suporte Atrupe"
 *   npm run superadmin:create -- --email ... --name ... --password "..." --dry-run
 */

import * as dotenv from 'dotenv';
import * as path from 'path';
import { randomBytes } from 'crypto';
import * as argon2 from 'argon2';
import { PrismaClient, SystemRole } from '@prisma/client';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export interface CreateSystemAdminArgs {
  email: string;
  name: string;
  role: SystemRole;
  password?: string;
  dryRun: boolean;
}

/** Lê --email, --name, --role (OWNER|STAFF, padrão STAFF), --password e --dry-run. */
export function parseArgs(argv: string[]): CreateSystemAdminArgs {
  const value = (flag: string) => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const email = value('--email')?.toLowerCase().trim();
  const name = value('--name')?.trim();
  const role = (value('--role') ?? 'STAFF').toUpperCase();
  if (!email || !email.includes('@')) throw new Error('Informe --email');
  if (!name) throw new Error('Informe --name');
  if (role !== 'OWNER' && role !== 'STAFF') {
    throw new Error('--role é OWNER (Dono) ou STAFF (Equipe)');
  }
  return {
    email,
    name,
    role,
    password: value('--password'),
    dryRun: argv.includes('--dry-run'),
  };
}

/** Uma senha de 16 caracteres, sem os que se confundem. */
export function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(16);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();

  try {
    const existing = await prisma.user.findUnique({
      where: { email: args.email },
      select: { id: true, name: true },
    });
    const systemCompany = await prisma.company.findFirst({
      where: { name: 'Sistema Atrupe' },
      select: { id: true },
    });
    const systemRole = systemCompany
      ? await prisma.role.findFirst({
          where: {
            name: 'Administrador do Sistema',
            companyId: systemCompany.id,
          },
          select: { id: true },
        })
      : null;

    // O e-mail de quem já entra numa conta-cliente não vira Super Admin: o
    // login dele passaria a abrir o Super Admin, e não a conta
    if (existing) {
      const accounts = await prisma.userRole.findMany({
        where: { userId: existing.id, isSystemAdmin: false },
        select: { role: { select: { company: { select: { name: true } } } } },
      });
      if (accounts.length) {
        const names = Array.from(
          new Set(accounts.map((link) => link.role.company.name)),
        ).join(', ');
        throw new Error(
          `${args.email} já entra na conta ${names}: ligado ao Super Admin, o login dele abriria o Super Admin, e não a conta. Use um e-mail só para o Super Admin.`,
        );
      }
    }

    console.log(
      `${args.email} (${args.name}): ${existing ? 'usuário existe' : 'usuário novo'}, nível ${args.role}`,
    );
    if (!systemCompany || !systemRole) {
      console.log(
        'A empresa "Sistema Atrupe" e o cargo "Administrador do Sistema" serão criados (os mesmos do seed).',
      );
    }
    if (args.dryRun) {
      console.log('\nDRY RUN — nenhuma alteração gravada.');
      return;
    }

    const companyId =
      systemCompany?.id ??
      (
        await prisma.company.create({
          data: {
            name: 'Sistema Atrupe',
            cnpj: '00.000.000/0000-00',
            legalName: 'Sistema Administrativo Atrupe',
            email: 'sistema@atrupe.com.br',
            isActive: true,
          },
          select: { id: true },
        })
      ).id;
    const roleId =
      systemRole?.id ??
      (
        await prisma.role.create({
          data: {
            name: 'Administrador do Sistema',
            companyId,
            isAdmin: true,
            isActive: true,
            permissions: ['*'],
          },
          select: { id: true },
        })
      ).id;

    let generated: string | null = null;
    let userId = existing?.id;
    if (!userId) {
      generated = args.password ? null : generatePassword();
      const created = await prisma.user.create({
        data: {
          email: args.email,
          password: await argon2.hash(args.password ?? generated!),
          name: args.name,
          isActive: true,
          isVerified: true,
          phone: '+55 (00) 00000-0000',
        },
        select: { id: true },
      });
      userId = created.id;
    } else if (args.password) {
      await prisma.user.update({
        where: { id: userId },
        data: { password: await argon2.hash(args.password) },
      });
    }

    await prisma.userRole.upsert({
      where: { userId_roleId: { userId, roleId } },
      create: { userId, roleId, isSystemAdmin: true, systemRole: args.role },
      update: { isSystemAdmin: true, systemRole: args.role },
    });

    console.log(
      `Pronto: ${args.email} é Super Admin ${args.role === 'OWNER' ? 'Dono' : 'Equipe'}.`,
    );
    if (generated) {
      console.log(
        `Senha gerada (guarde agora, não é mostrada de novo): ${generated}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message ?? error);
    process.exit(1);
  });
}
