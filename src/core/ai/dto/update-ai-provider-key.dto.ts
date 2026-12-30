import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * A chave de um provedor. O registro do Super Admin esconde os dois campos
 * pelo nome ("key" e "password"): outro nome deixaria a chave gravada nele.
 */
export class UpdateAiProviderKeyDto {
  /** `null` remove a chave do painel. */
  @ValidateIf((dto: UpdateAiProviderKeyDto) => dto.apiKey !== null)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  @Matches(/^[\x21-\x7e]{10,}$/, { message: 'Confira a chave colada.' })
  apiKey: string | null;

  @IsString()
  @IsNotEmpty({ message: 'Digite a sua senha.' })
  password: string;
}
