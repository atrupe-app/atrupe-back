import {
  Body,
  Controller,
  Headers,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { BetaHandoffService } from './beta-handoff.service';
import { ActivityMonitorService } from '../activity-monitor/activity-monitor.service';
import { AuthThrottlerGuard } from './guards/auth-throttler.guard';
import { LocalAuthGuard } from './guards/local.guard';
import { JwtRefreshGuard } from './guards/jwt-refresh.guard';
import { LoginResponse } from './interfaces/auth.interfaces';
import {
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiBody,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { IsEmail, IsString, MinLength, MaxLength } from 'class-validator';
import { browserMetaOf } from '../signup-protection/request-meta';
import { ApiProperty } from '@nestjs/swagger';
import { TurnstileService } from '../signup-protection/turnstile.service';
import { ProviderAuthService } from './provider/provider-auth.service';
import { ProviderEnterDto, ProviderSignupDto } from './provider/provider.dto';

class LoginDto {
  @ApiProperty({ example: 'user@email.com' })
  @IsEmail({}, { message: 'E-mail inválido' })
  @MaxLength(255)
  username: string;

  @ApiProperty({ example: '1234abc@' })
  @IsString()
  @MinLength(4, { message: 'Senha deve ter no mínimo 4 caracteres' })
  @MaxLength(128)
  password: string;

  @ApiProperty({ example: false, required: false })
  remember?: boolean;
}

class BetaHandoffDto {
  @ApiProperty({ description: 'O ingresso dado pelo endereço de sempre' })
  @IsString()
  @MaxLength(2000)
  ticket: string;
}

@Controller('auth')
@ApiTags('Autenticação')
@UseGuards(AuthThrottlerGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly activityMonitorService: ActivityMonitorService,
    private readonly betaHandoff: BetaHandoffService,
    private readonly providerAuth: ProviderAuthService,
    private readonly turnstile: TurnstileService,
  ) {}

  /**
   * "Continuar com Google" e "Continuar com Microsoft" (17/12/2026). Recebe o
   * comprovante do provedor, que o servidor do front acabou de receber, e o
   * confere por inteiro. Com conta, devolve a mesma resposta do login; sem
   * conta, o vale para a etapa "Dados da sua empresa". As recusas levam os
   * mesmos códigos do login com senha.
   */
  @Post('provider')
  @Throttle({ auth: { limit: 10, ttl: 60000 } })
  @ApiOperation({
    summary: 'Entra com o comprovante do Google ou da Microsoft',
  })
  async enterWithProvider(@Req() req, @Body() dto: ProviderEnterDto) {
    const entry = await this.providerAuth.enter(
      dto.provider,
      dto.idToken,
      browserMetaOf(req),
    );
    if (entry.entered === false) return entry;
    // Sem o refresh token: o front não o usa
    const { refresh_token: _refresh, ...response } = entry.login;
    this.trackLogin(req, response);
    return { entered: true, ...response };
  }

  /**
   * O fim do cadastro pelo provedor: cria a conta com o vale e os dados da
   * empresa. A resposta é a do cadastro por e-mail (`create-password`).
   */
  @Post('provider/signup')
  @Throttle({ auth: { limit: 3, ttl: 60000 } })
  @ApiOperation({ summary: 'Cria a conta a partir do Google ou da Microsoft' })
  async signupWithProvider(@Req() req, @Body() dto: ProviderSignupDto) {
    const meta = browserMetaOf(req);
    // A verificação contra robôs, como no primeiro passo do cadastro
    await this.turnstile.assertHuman(dto.turnstileToken, meta.ip);
    const result = await this.providerAuth.signup(dto, meta);
    return {
      message: 'Conta criada com sucesso.',
      eventId: result.eventId,
      underReview: result.underReview === true,
      beta: result.beta === true,
    };
  }

  @Post('login')
  @Throttle({ auth: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Realiza o login do usuário' })
  @ApiBody({
    description: 'Payload para login',
    type: LoginDto,
    examples: {
      example: {
        summary: 'Exemplo de payload',
        value: {
          username: 'teste@email.com',
          password: '1234abc@',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Login realizado com sucesso.',
    schema: {
      example: {
        id: 'uuid-do-usuario',
        name: 'Nome do Usuário',
        email: 'usuario@email.com',
        avatar: 'url-do-avatar',
        role: 'Nome do Cargo',
        employeeId: 'uuid-do-funcionario',
        isAdmin: true,
        permissions: ['client:create', 'client:view', 'product:create'],
        company: {
          id: 'uuid-da-empresa',
          name: 'Nome da Empresa',
          legalName: 'Razão Social da Empresa',
          logo: 'url-da-logo',
          favicon: 'url-do-favicon',
          logoDark: 'url-da-logo-para-tema-escuro',
          theme: {
            engine: 1,
            brand: '#1D3F9E',
            accent: null,
            background: 'marca',
          },
          subscription: 'LITE',
          trialEndsAt: null,
          features: [
            'user_limit_5',
            'additional_cnpj',
            'sectors_management',
            'sales_orders_full',
            'quick_sale',
            'accounts_receivable',
            'accounts_payable',
            'cash_control',
            'pdv',
            'products_full',
            'clients_full',
          ],
        },
        access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9......',
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Credenciais inválidas.',
  })
  @UseGuards(LocalAuthGuard)
  async login(@Req() req) {
    // "Continuar conectado": a sessão vale 24 horas no lugar de 4
    const response = await this.authService.login(req.user, {
      remember: req.body?.remember === true,
    });
    this.trackLogin(req, response);
    return response;
  }

  @Post('refresh')
  @Throttle({ auth: { limit: 10, ttl: 60000 } })
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Renova o access token usando o refresh token' })
  @ApiResponse({
    status: 201,
    description: 'Token renovado com sucesso.',
    schema: {
      example: {
        access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9......',
        refresh_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9......',
        sessionId: 'uuid-da-sessao',
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Refresh token inválido ou expirado.',
  })
  @UseGuards(JwtRefreshGuard)
  async refresh(@Req() req) {
    const response = await this.authService.refreshToken(req.user);
    this.activityMonitorService
      .trackActivity({
        userId: req.user.userId,
        companyId: req.user.companyId,
        employeeId: req.user.employeeId,
        sessionId: response.sessionId,
        endpoint: '/auth/refresh',
        method: 'POST',
        isSystemAdmin: req.user.role === 'SYSTEM_ADMIN',
        ipAddress:
          req.headers['x-user-ip'] ||
          req.headers['x-forwarded-for'] ||
          req.connection.remoteAddress,
        userAgent: req.headers['x-user-agent'] || req.headers['user-agent'],
      })
      .catch((error) => {
        console.error('Erro ao rastrear refresh:', error);
      });
    return response;
  }

  /**
   * O ingresso para entrar no beta já logado, para quem está com a sessão
   * aberta no endereço de sempre. Sem o JwtAuthGuard, que recusaria justamente
   * quem está no beta: o serviço confere o token.
   */
  @Post('beta-handoff')
  @Throttle({ auth: { limit: 10, ttl: 60000 } })
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Ingresso de uso único para entrar no beta' })
  betaHandoffTicket(@Headers('authorization') authorization?: string) {
    return this.betaHandoff.issueFromSession(authorization);
  }

  /**
   * A entrada no beta com o ingresso do endereço de sempre (11/12/2026): a
   * mesma resposta do login. Sem o refresh token: o front não o usa, e a
   * sessão aberta por ingresso não deve durar mais que a de origem.
   */
  @Post('beta-handoff/enter')
  @Throttle({ auth: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Entra no beta com o ingresso' })
  async enterBeta(@Req() req, @Body() dto: BetaHandoffDto) {
    const { user, remember, expiresInSeconds } = await this.betaHandoff.redeem(
      dto.ticket,
      browserMetaOf(req),
    );
    const { refresh_token: _refresh, ...response } =
      await this.authService.login(user, { remember, expiresInSeconds });
    this.trackLogin(req, response);
    return response;
  }

  /** A entrada no monitor de atividade. Falhar aqui não impede o login. */
  private trackLogin(
    req: any,
    response: Pick<
      LoginResponse,
      'id' | 'company' | 'employeeId' | 'sessionId' | 'isSystemAdmin'
    >,
  ) {
    this.activityMonitorService
      .trackActivity({
        userId: response.id,
        companyId: response.company?.id,
        employeeId: response.employeeId || undefined,
        sessionId: response.sessionId,
        endpoint: '/auth/login',
        method: 'POST',
        isSystemAdmin: !!response.isSystemAdmin,
        ipAddress:
          req.headers['x-user-ip'] ||
          req.headers['x-forwarded-for'] ||
          req.connection.remoteAddress,
        userAgent: req.headers['x-user-agent'] || req.headers['user-agent'],
      })
      .catch((error) => {
        console.error('Erro ao rastrear login:', error);
      });
  }
}
