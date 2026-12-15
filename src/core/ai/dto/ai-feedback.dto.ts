import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/** A avaliação de uma resposta: "none" apaga a que a pessoa tinha dado. */
export class AiFeedbackDto {
  @IsIn(['up', 'down', 'none'])
  value: 'up' | 'down' | 'none';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

/** O campo que acompanha o arquivo no envio de áudio ou foto. */
export class AiTranscribeDto {
  @IsOptional()
  @IsIn(['order', 'chat'])
  purpose?: 'order' | 'chat';
}
