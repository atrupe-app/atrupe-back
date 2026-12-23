import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class ProviderEnterDto {
  @ApiProperty({ enum: ['GOOGLE', 'MICROSOFT'] })
  @IsIn(['GOOGLE', 'MICROSOFT'])
  provider: 'GOOGLE' | 'MICROSOFT';

  @ApiProperty({ description: 'O comprovante (id_token) que o provedor deu' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  idToken: string;
}

export class ProviderSignupDto {
  @ApiProperty({
    description: 'O vale de cadastro devolvido por /auth/provider',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  voucher: string;

  @ApiProperty({ description: 'Nome completo (o do provedor, se vier vazio)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;

  @ApiProperty({ description: 'Nome fantasia' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  company: string;

  @ApiProperty({ description: 'Celular' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  mobile: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  oppref?: string;

  @IsOptional()
  @IsObject()
  utm?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  gclid?: string;

  // A origem do cadastro (`{ first, last }`), como no cadastro por e-mail:
  // sem validação de formato, o que vier estranho é descartado.
  @IsOptional()
  origin?: unknown;

  @IsOptional()
  @IsBoolean()
  termsAccepted?: boolean;

  @IsOptional()
  @IsInt()
  termsVersion?: number;

  @IsOptional()
  @IsBoolean()
  automation?: boolean;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: 'Token da verificação contra robôs (Cloudflare Turnstile)',
    required: false,
  })
  turnstileToken?: string;
}
