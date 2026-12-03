#!/usr/bin/env node
/**
 * Concede 'financial:pdv_cancel_paid' aos cargos que hoje cancelam a venda
 * paga na frente de caixa.
 *
 * Até esta mudança POST /financial/pdv/sale/:id/reverse exigia
 * 'financial:pdv:delete', a MESMA permissão de "Descartar trabalho não
 * retirado". Agora "Cancelar venda paga" é um recurso próprio (FC-13, D3,
 * 03/12/2026): quem opera o caixa cancela a venda recebida no próprio caixa
 * aberto, e a recebida em outro caixa (ou em outro dia, fora da frente de
 * caixa) só com a permissão nova. O "Descartar" continua no 'delete'.
 *
 * Decisão do Maicol (03/12/2026): quem tem o "Excluir" da frente de caixa
 * ganha "Cancelar venda paga"; a partir daí a tela de cargos tira uma sem
 * mexer na outra.
 *
 * É idempotente.
 *
 * Uso:
 *   npm run permissions:cancelar-venda-paga:dry   # relatório, não escreve
 *   npm run permissions:cancelar-venda-paga       # aplica
 */

import * as dotenv from 'dotenv';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const DRY_RUN = process.argv.includes('--dry-run');

const SOURCE_RESOURCE = 'financial:pdv';
const TARGET_RESOURCE = 'financial:pdv_cancel_paid';

/** Quantos cargos atualizar por transação. */
const BATCH_SIZE = 200;

/** Ações que, no recurso de origem, davam o poder de cancelar a venda paga. */
const GRANTING_ACTIONS = ['delete', '*'];

function hasGrantingPermission(permissions: string[]): boolean {
  return permissions.some((policy) => {
    if (policy === '*') return true;
    const parts = policy.split(':');
    if (parts.length !== 3) return false;
    const resource = `${parts[0]}:${parts[1]}`;
    return resource === SOURCE_RESOURCE && GRANTING_ACTIONS.includes(parts[2]);
  });
}

/**
 * Acrescenta view+edit do recurso próprio, sem duplicar e sem reordenar o
 * que já existe. Devolve o array original quando nada muda, para o chamador
 * poder pular a escrita.
 */
export function grantCancelPaidPermission(permissions: string[]): string[] {
  if (!hasGrantingPermission(permissions)) return permissions;

  const result = [...permissions];
  for (const action of ['view', 'edit']) {
    const policy = `${TARGET_RESOURCE}:${action}`;
    if (!result.includes(policy)) result.push(policy);
  }

  return result.length === permissions.length ? permissions : result;
}

async function main() {
  const prisma = new PrismaClient();

  try {
    const roles = await prisma.role.findMany({
      select: { id: true, name: true, companyId: true, permissions: true },
    });

    const pending = roles
      .map((role) => ({
        role,
        next: grantCancelPaidPermission(role.permissions || []),
      }))
      .filter(({ role, next }) => next !== (role.permissions || []));

    console.log(
      `${roles.length} cargos analisados; ${pending.length} precisam de ${TARGET_RESOURCE}.`,
    );

    for (const { role, next } of pending) {
      console.log(
        `  - [${role.companyId}] ${role.name} (${role.id}): +${next
          .filter((p) => !(role.permissions || []).includes(p))
          .join(', ')}`,
      );
    }

    if (DRY_RUN) {
      console.log('\nDRY RUN — nenhuma alteração gravada.');
      return;
    }

    if (pending.length === 0) {
      console.log('Nada a fazer.');
      return;
    }

    for (let i = 0; i < pending.length; i += BATCH_SIZE) {
      const batch = pending.slice(i, i + BATCH_SIZE);
      await prisma.$transaction(
        batch.map(({ role, next }) =>
          prisma.role.update({
            where: { id: role.id },
            data: { permissions: next },
          }),
        ),
      );
      console.log(
        `Gravados ${Math.min(i + BATCH_SIZE, pending.length)}/${pending.length}`,
      );
    }

    console.log('Concluído.');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
