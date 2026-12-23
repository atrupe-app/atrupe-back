import {
  IsOptional,
  ValidateNested,
  IsBoolean,
  IsInt,
  Min,
  Matches,
} from 'class-validator';
import { IsCnpj } from '../../../helpers/validators/cnpj';
import { Type, Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class CreateAddressDto {
  @IsOptional()
  @ApiProperty({
    description: 'CEP',
    required: true,
    example: '12345-678',
  })
  zipcode: string;

  @IsOptional()
  @ApiProperty({
    description: 'Estado',
    required: true,
    example: 'São Paulo',
  })
  state: string;

  @IsOptional()
  @ApiProperty({
    description: 'Cidade',
    required: true,
    example: 'São Paulo',
  })
  city: string;

  @IsOptional()
  @ApiProperty({
    description: 'Bairro',
    required: true,
    example: 'Centro',
  })
  neighborhood: string;

  @IsOptional()
  @ApiProperty({
    description: 'Rua',
    required: true,
    example: 'Rua das Inovações',
  })
  street: string;

  @IsOptional()
  @ApiProperty({
    description: 'Número',
    required: true,
    example: '123',
  })
  number: string;

  @IsOptional()
  @ApiProperty({
    description: 'Complemento',
    required: false,
    example: 'Sala 456',
  })
  complement?: string;
}

export class CreateGeneralInfoDto {
  @IsOptional()
  @ApiProperty({
    description: 'Nome da empresa',
    required: true,
    example: 'Tech Innovators Ltda',
  })
  name: string;

  @IsOptional()
  @ApiProperty({
    description: 'Razão social',
    required: true,
    example: 'Tech Innovators',
  })
  legalName: string;

  @IsOptional()
  @Transform(({ value }) =>
    !value || value.trim() === '' ? undefined : value.trim(),
  )
  @IsCnpj()
  @ApiProperty({
    description: 'CNPJ da empresa',
    required: true,
    example: '12.345.678/0001-99',
  })
  cnpj: string;

  @IsOptional()
  @ApiProperty({
    description: 'Email',
    required: true,
    example: 'contato@techinnovators.com',
  })
  email: string;

  @IsOptional()
  @ApiProperty({
    description: 'Site',
    required: false,
    example: 'https://www.techinnovators.com',
  })
  siteUrl?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Telefone fixo',
    required: false,
    example: '+55 11 1234-5678',
  })
  phone?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Telefone celular',
    required: false,
    example: '+55 11 98765-4321',
  })
  mobile?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Inscrição Estadual',
    required: false,
    example: '123456789',
  })
  stateRegistration?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Inscrição Municipal',
    required: false,
    example: '987654321',
  })
  municipalRegistration?: string;
}

/** `#RRGGBB`, em maiúsculas, como o front grava. */
const THEME_HEX = /^#[0-9A-F]{6}$/;
/**
 * Os fundos do motor (`marca`, `solido`, `malha`, `padrao`) ou um cinza
 * (`cz-...`, src/lib/theme/grays.ts do front). Um cinza novo não pede
 * mudança aqui; o front troca o que não conhece por `marca`.
 */
const THEME_BACKGROUND = /^(marca|solido|malha|padrao|cz-[a-z0-9-]{1,40})$/;

/**
 * A cor da marca (whitelabel), contrato em docs/backend/pendencias.md do
 * front. Só as entradas: os tons saem delas e da versão do motor (engine).
 */
export class CompanyThemeDto {
  @IsInt()
  @Min(1)
  @ApiProperty({ description: 'Versão do motor de tons', example: 1 })
  engine: number;

  @Matches(THEME_HEX, { message: 'brand deve ser #RRGGBB em maiúsculas' })
  @ApiProperty({ description: 'Cor da marca', example: '#1D3F9E' })
  brand: string;

  @IsOptional()
  @Matches(THEME_HEX, { message: 'accent deve ser #RRGGBB em maiúsculas' })
  @ApiProperty({
    description: 'Cor de apoio (a segunda cor do logo), ou null',
    required: false,
    nullable: true,
    example: null,
  })
  accent?: string | null;

  @Matches(THEME_BACKGROUND, { message: 'background inválido' })
  @ApiProperty({ description: 'Fundo da área de trabalho', example: 'marca' })
  background: string;
}

export class CreatePersonalizationDto {
  @IsOptional()
  @ApiProperty({
    description: 'URL do logo',
    required: false,
    example: 'https://example.com/logo.png',
  })
  logoUrl?: string;

  @IsOptional()
  @ApiProperty({
    description: 'URL do favicon',
    required: false,
    example: 'https://example.com/favicon.ico',
  })
  favIconUrl?: string;

  @IsOptional()
  @ApiProperty({
    description: 'URL do logo para o tema escuro (letras claras)',
    required: false,
    example: 'https://example.com/logo-escuro.png',
  })
  logoDarkUrl?: string;

  @IsOptional()
  @ApiProperty({
    description:
      'Imagem do cabeçalho dos documentos, no lugar da faixa automática (vazio volta ao padrão)',
    required: false,
    example: 'https://example.com/cabecalho.png',
  })
  headerImageUrl?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Textos antes dos itens',
    required: false,
    example: 'Observações importantes:',
  })
  textsBeforeItems?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Textos depois dos itens',
    required: false,
    example: 'Agradecemos a preferência!',
  })
  textsAfterItems?: string;

  // Sem cor (o laranja da Atrupe) o front não manda o campo; para apagar a
  // cor salva, manda null
  @IsOptional()
  @ValidateNested()
  @Type(() => CompanyThemeDto)
  @ApiProperty({
    description: 'Cor da marca; null apaga a cor salva',
    required: false,
    nullable: true,
    type: () => CompanyThemeDto,
  })
  theme?: CompanyThemeDto | null;
}

export class CreateSocialNetworksDto {
  @IsOptional()
  @ApiProperty({
    description: 'Instagram da empresa',
    required: false,
    example: 'minhaempresa',
  })
  instagram?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Facebook da empresa',
    required: false,
    example: 'minhaempresa',
  })
  facebook?: string;

  @IsOptional()
  @ApiProperty({
    description: 'LinkedIn da empresa',
    required: false,
    example: 'minhaempresa',
  })
  linkedin?: string;
}

export class CreateFiscalDto {
  @IsOptional()
  @ApiProperty({
    description: 'CNAE',
    required: false,
    example: '1234567',
  })
  cnae?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Chave do parceiro',
    required: false,
    example: 'ElsppfsapoPo23w4+PH545s5MA==',
  })
  partnerKey?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Chave de acesso (AccessKey)',
    required: false,
    example: 'ElsppfsapoPo23w4+PH545s5MA==',
  })
  accessKey?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Tipo do certificado',
    required: false,
    example: 'A1',
    enum: ['A1', 'A3'],
  })
  certificateType?: 'A1' | 'A3';

  @IsOptional()
  @ApiProperty({
    description: 'Descrição do certificado',
    required: false,
    example: 'Certificado Matriz',
  })
  certificateDescription?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Senha do certificado',
    required: false,
    example: '********',
  })
  certificatePassword?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Certificado em Base64',
    required: false,
  })
  certificate?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Nome do arquivo do certificado',
    required: false,
  })
  certificateName?: string;
}

export class CreateCompanyDto {
  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'Ativo',
    required: false,
    example: true,
  })
  isActive?: boolean;
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateGeneralInfoDto)
  @ApiProperty({
    description: 'Informações gerais',
    required: true,
    type: () => CreateGeneralInfoDto,
  })
  general: CreateGeneralInfoDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateAddressDto)
  @ApiProperty({
    description: 'Endereço',
    required: true,
    type: () => CreateAddressDto,
  })
  address: CreateAddressDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreatePersonalizationDto)
  @ApiProperty({
    description: 'Personalização',
    required: false,
    type: () => CreatePersonalizationDto,
  })
  personalization?: CreatePersonalizationDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateSocialNetworksDto)
  @ApiProperty({
    description: 'Redes sociais',
    required: false,
    type: () => CreateSocialNetworksDto,
  })
  socialNetworks?: CreateSocialNetworksDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => CreateFiscalDto)
  @ApiProperty({
    description: 'Dados fiscais',
    required: false,
    type: () => CreateFiscalDto,
  })
  fiscal?: CreateFiscalDto;
}
