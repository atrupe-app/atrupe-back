import { ForbiddenException } from '@nestjs/common';

/**
 * A recusa pelo vendedor diz o que falta e onde liberar: o aviso vago deixava
 * o usuário sem saber que o motivo era o cargo ou o perfil de vendedor
 * (Maicol, 15/12/2026). Vale para o orçamento, o pagamento e a entrega.
 */
type Action = 'view' | 'edit';

const PERMISSION = (action: Action) =>
  `"Vendas › Vendas de outros Vendedores" (${action === 'view' ? 'Visualiza' : 'Edita'})`;
const ROLES_PATH =
  'Quem administra a conta libera em Configurações › Empresa e sistema › Colaboradores e usuários › Cargos.';

export const OTHER_SELLER = 'OTHER_SELLER';
export const OTHER_SELLER_MESSAGE: Record<Action, string> = {
  view: `Este orçamento é de outro vendedor. Para abrir, seu cargo precisa da permissão ${PERMISSION('view')}. ${ROLES_PATH}`,
  edit: `Este orçamento é de outro vendedor. Para alterar, seu cargo precisa da permissão ${PERMISSION('edit')}. ${ROLES_PATH}`,
};
export const CREATE_FOR_OTHER_SELLER = `Você só pode criar orçamento no seu nome. Para criar no nome de outro vendedor, seu cargo precisa da permissão ${PERMISSION('edit')}. ${ROLES_PATH}`;
export const NOT_A_SELLER = `Você não está no Perfil de vendedor, por isso seu nome não aparece na lista. Para criar orçamento, quem administra a conta inclui você em Configurações › Vendas › Perfil de vendedor. Para criar no nome de outro vendedor, seu cargo precisa da permissão ${PERMISSION('edit')}.`;

/** O 403 do orçamento de outro vendedor, com o código e o motivo. */
export function otherSellerDenied(
  action: Action,
  message: string = OTHER_SELLER_MESSAGE[action],
) {
  return new ForbiddenException({
    statusCode: 403,
    error: 'Forbidden',
    code: OTHER_SELLER,
    message,
  });
}
