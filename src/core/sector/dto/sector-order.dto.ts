import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/** A ordem dos setores (Maicol, 28/11/2026): os ids na ordem nova. */
export class SectorOrderDto {
  @IsArray()
  @ArrayMaxSize(300)
  @IsUUID(undefined, { each: true })
  @ApiProperty({ type: [String] })
  ids: string[];
}
