import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { SystemAdminGuard } from '../auth/guards/system-admin.guard';
import { SystemAdminAuditService } from './system-admin-audit.service';

class AuditQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @MaxLength(60) userId?: string;
  @IsOptional() @IsString() @MaxLength(60) companyId?: string;
  @IsOptional() @IsString() @MaxLength(40) from?: string;
  @IsOptional() @IsString() @MaxLength(40) to?: string;
  @IsOptional() @IsString() @MaxLength(120) q?: string;
}

/**
 * O registro do Super Admin (§B, 03/12/2026). Por enquanto todo Super Admin
 * vê; a regra reserva ao Dono, e a limitação vem com as demais (Maicol).
 */
@ApiTags('Registro do Super Admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SystemAdminGuard)
@Controller('system-admin')
export class SystemAdminAuditController {
  constructor(private readonly audit: SystemAdminAuditService) {}

  @Get('audit')
  @ApiOperation({ summary: 'O que cada Super Admin fez (Super Admin)' })
  list(@Query() query: AuditQueryDto) {
    return this.audit.list(query);
  }

  @Get('audit/users')
  @ApiOperation({ summary: 'Os Super Admins e o nível de cada um' })
  users() {
    return this.audit.users();
  }
}
