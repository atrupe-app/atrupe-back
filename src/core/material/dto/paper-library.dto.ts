import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsString } from 'class-validator';

/** Os códigos dos papéis da biblioteca escolhidos para importar. */
export class ImportPaperLibraryDto {
  @ApiProperty({ type: [String], example: ['BP-001', 'BP-003'] })
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  codes: string[];
}
