import { All, Controller, NotFoundException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';

/**
 * A armadilha (seguranca.md, SEG-4): rotas que nenhuma tela chama, com nome
 * de coisa valiosa. O AccessGuard vê a chamada com um login válido e bloqueia;
 * aqui só se responde "não encontrado", como se a rota não existisse. Ficam
 * de fora da documentação da API. Os caminhos são os de TRAP_PATHS.
 */
@ApiExcludeController()
@Controller()
export class AccessTrapController {
  @All([
    'export/all',
    'backup/download',
    'composition/formulas/all',
    'pricing/method/export',
    'internal/dump',
  ])
  trap() {
    throw new NotFoundException();
  }
}
