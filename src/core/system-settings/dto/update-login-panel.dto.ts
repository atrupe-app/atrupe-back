import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IMAGE_POSITIONS } from '../login-panel';

const HTTPS = /^https:\/\//i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

class LoginPanelImageDto {
  @ApiProperty({ description: 'Endereço https da imagem já enviada' })
  @IsString()
  @MaxLength(2000)
  @Matches(HTTPS, { message: 'A imagem precisa de um endereço https.' })
  url: string;

  @ApiProperty({ enum: IMAGE_POSITIONS })
  @IsIn(IMAGE_POSITIONS)
  position: (typeof IMAGE_POSITIONS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  alt?: string | null;
}

class LoginPanelLinkDto {
  @IsString()
  @MaxLength(60)
  label: string;

  @IsString()
  @MaxLength(2000)
  @Matches(HTTPS, { message: 'O link precisa de um endereço https.' })
  href: string;
}

class LoginPanelNoticeDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  eyebrow?: string | null;

  @IsString()
  @MaxLength(120)
  title: string;

  @IsString()
  @MaxLength(400)
  text: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  icon?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(HTTPS, {
    message: 'A imagem do aviso precisa de um endereço https.',
  })
  image?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => LoginPanelLinkDto)
  link?: LoginPanelLinkDto | null;

  @Matches(DAY, { message: 'A data de início vem como AAAA-MM-DD.' })
  from: string;

  @Matches(DAY, { message: 'A data de fim vem como AAAA-MM-DD.' })
  until: string;
}

export class UpdateLoginPanelDto {
  @ApiPropertyOptional({
    description: 'A imagem do quadro; null volta à imagem padrão da marca',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LoginPanelImageDto)
  image?: LoginPanelImageDto | null;

  @ApiProperty({ type: [LoginPanelNoticeDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => LoginPanelNoticeDto)
  notices: LoginPanelNoticeDto[];
}
