import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
  Body,
} from '@nestjs/common';
import { ContractService } from './contract.service';
import { ContractHistoryService } from './contract-history.service';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { SystemAdminGuard } from '../auth/guards/system-admin.guard';
import { Response, Request } from 'express';
import { CreateContractDto } from './dtos';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

interface RequestWithUser extends Request {
  user: {
    userId: string;
    username: string;
    companyId: string;
    role: string;
    isAdmin: boolean;
  };
}

@ApiTags('Contratos')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Controller('contract')
export class ContractController {
  constructor(
    private readonly contractService: ContractService,
    private readonly contractHistory: ContractHistoryService,
  ) {}

  // Criar versão de contrato define o texto que todos os clientes aceitam:
  // é ato de admin do sistema, não de qualquer usuário autenticado.
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @Post()
  async createContract(@Body() createContractDto: CreateContractDto) {
    return this.contractService.createContract(createContractDto);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/accept')
  async acceptContract(@Param('id') id: string, @Req() req: RequestWithUser) {
    return this.contractService.acceptContract({
      contractId: id,
      userId: req.user.userId,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @UseGuards(JwtAuthGuard)
  @Get('terms')
  async getTerms(@Res() res: Response) {
    return this.contractService.findContract(res);
  }

  @UseGuards(JwtAuthGuard)
  @Get('accepted')
  async getAcceptedContract(@Req() req: RequestWithUser) {
    return this.contractService.getAcceptedContract(req.user.userId, req);
  }

  /**
   * O histórico do contrato da empresa da sessão (12/12/2026): o aceite do
   * primeiro contrato, a atualização para a versão em vigor e os outros
   * aceites. É da empresa, como o contrato aceito: quem vê a assinatura vê.
   */
  @UseGuards(JwtAuthGuard)
  @Get('history')
  async getHistory(@Req() req: RequestWithUser) {
    if (!req.user.companyId) {
      throw new NotFoundException('Empresa não encontrada');
    }
    return this.contractHistory.history(req.user.companyId);
  }

  /**
   * O mesmo histórico nos dados do cliente no Super Admin, com o navegador,
   * o resumo do texto aceito e o contratante de cada aceite.
   */
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @Get('companies/:companyId/history')
  async getCompanyHistory(@Param('companyId') companyId: string) {
    return this.contractHistory.history(companyId, { detailed: true });
  }

  /** O texto de uma versão do contrato, para ler o que foi aceito. */
  @UseGuards(JwtAuthGuard)
  @Get('versions/:id')
  async getVersion(@Param('id') id: string) {
    return this.contractHistory.version(id);
  }
}
