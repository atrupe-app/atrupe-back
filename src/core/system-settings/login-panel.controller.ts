import { Body, Controller, Get, Put, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { SystemAdminGuard } from '../auth/guards/system-admin.guard';
import { SystemSettingsService } from './system-settings.service';
import { UpdateLoginPanelDto } from './dto/update-login-panel.dto';

/**
 * O quadro ao lado do formulário de entrada (login-panel.ts). A leitura é sem
 * sessão, porque quem lê é a tela de login; a troca é só do Super Admin.
 */
@ApiTags('Tela de entrada')
@Controller('login-panel')
export class LoginPanelController {
  constructor(private readonly settings: SystemSettingsService) {}

  @Get()
  @ApiOperation({
    summary: 'A imagem e os avisos ao lado do login (público)',
  })
  async read(@Res() res: Response) {
    const panel = await this.settings.getLoginPanel();
    res.set('cache-control', 'public, max-age=60').json(panel);
  }

  @Put()
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Troca a imagem e os avisos ao lado do login' })
  update(@Body() dto: UpdateLoginPanelDto) {
    return this.settings.updateLoginPanel(dto);
  }
}
