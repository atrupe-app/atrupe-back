import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

/** Teto de complementos por produto. */
export const MAX_COMPLEMENTS = 50;

/** PUT /product/:id/complement: os complementos que o produto oferece. */
export class SaveProductComplementsDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_COMPLEMENTS, {
    message: 'Um produto oferece até 50 complementos',
  })
  @IsUUID(undefined, { each: true, message: 'Complemento inválido' })
  @ApiProperty({ type: [String], description: 'Na ordem em que aparecem' })
  complementIds: string[];
}
