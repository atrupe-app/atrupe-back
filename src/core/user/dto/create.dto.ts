import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateMailVerificationDto {
  @IsNotEmpty()
  @ApiProperty({
    description: 'Email do usuário',
    example: 'johndoe@example.com',
    required: true,
  })
  email: string;

  @IsString()
  @ApiProperty({
    description: 'Nome do usuário',
    example: 'John Doe',
    required: false,
  })
  name?: string;

  @IsString()
  @ApiProperty({
    description: 'Nome da empresa',
    example: 'Empresa XYZ',
    required: false,
  })
  companyName?: string;

  @IsString()
  @ApiProperty({
    description: 'Telefone do usuário',
    example: '(11) 98765-4321',
    required: false,
  })
  phone?: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: 'Token da verificação contra robôs (Cloudflare Turnstile)',
    required: false,
  })
  turnstileToken?: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'navigator.webdriver do navegador do cadastro',
    required: false,
  })
  automation?: boolean;

  // A origem do cadastro, lida dos cookies do site: `{ first, last }`. Sem
  // validação de formato de propósito — o que vier estranho é descartado em
  // signup-origin.ts, e o cadastro nunca é recusado por causa disto.
  @IsOptional()
  @ApiProperty({
    description: 'Origem do cadastro (primeira visita e visita mais recente)',
    required: false,
  })
  origin?: unknown;
}

export class CreateUserDto {
  @IsNotEmpty()
  @ApiProperty({
    description: 'Email do usuário',
    example: 'johndoe@example.com',
    required: true,
  })
  email: string;

  @IsNotEmpty()
  @IsString()
  @ApiProperty({
    description: 'Nome do usuário',
    example: 'John Doe',
    required: true,
  })
  name: string;

  @IsNotEmpty()
  @IsString()
  @ApiProperty({
    description: 'Nome fantasia do usuário',
    example: 'John Doe',
    required: true,
  })
  company: string;

  @IsNotEmpty()
  @IsString()
  @ApiProperty({
    description: 'Telefone do usuário',
    example: '1234567890',
    required: true,
  })
  mobile: string;

  @IsNotEmpty()
  @IsString()
  @ApiProperty({
    description: 'Senha do usuário',
    example: '123456',
    required: true,
  })
  password: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: 'Parâmetro de atribuição oppref (OpenAI Ads)',
    required: false,
  })
  oppref?: string;

  @IsOptional()
  @IsObject()
  @ApiProperty({
    description: 'Parâmetros UTM de atribuição (utm_source, utm_medium, ...)',
    required: false,
  })
  utm?: Record<string, string>;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: 'gclid (Google Ads click id) de atribuição',
    required: false,
  })
  gclid?: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'Aceite dos Termos de Uso do teste gratuito',
    required: false,
  })
  termsAccepted?: boolean;

  @IsOptional()
  @IsInt()
  @ApiProperty({
    description: 'Versão dos Termos de Uso aceita',
    required: false,
  })
  termsVersion?: number;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'navigator.webdriver do navegador do cadastro',
    required: false,
  })
  automation?: boolean;
}

export class CreateUserByEmployeeDto {
  @IsString()
  @ApiProperty({
    description: 'ID do funcionário',
    example: '1234567890',
    required: true,
  })
  employeeId: string;

  @IsNotEmpty()
  @ApiProperty({
    description: 'Email do usuário',
    example: 'johndoe@example.com',
    required: true,
  })
  email: string;

  @IsString()
  @ApiProperty({
    description: 'Nome do usuário',
    example: 'John Doe',
    required: true,
  })
  name: string;

  company: string;

  @IsString()
  @ApiProperty({
    description: 'Senha do usuário',
    example: '123456',
    required: true,
  })
  password: string;
}
