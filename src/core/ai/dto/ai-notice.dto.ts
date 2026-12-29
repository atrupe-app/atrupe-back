import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  Matches,
  ValidateNested,
} from 'class-validator';
import {
  AI_NOTICE_KEYS,
  AI_NOTICE_REF_LIMIT,
  AiNoticeKey,
} from '../ai-notice-ref';
import { AI_NOTICE_ACTIONS, AiNoticeAction } from '../ai-notice.service';

class AiNoticeMarkItemDto {
  @IsIn(AI_NOTICE_KEYS)
  key: AiNoticeKey;

  /** As marcas que a pessoa tinha na tela, como vieram no resumo. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(AI_NOTICE_REF_LIMIT)
  @Matches(/^[0-9a-f]{10}$/, { each: true })
  refs: string[];
}

/** O que a pessoa fez com um ou mais avisos do assistente. */
export class AiNoticeMarkDto {
  @IsIn(AI_NOTICE_ACTIONS)
  action: AiNoticeAction;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(AI_NOTICE_KEYS.length)
  @ValidateNested({ each: true })
  @Type(() => AiNoticeMarkItemDto)
  items: AiNoticeMarkItemDto[];
}

/** O resumo da manhã por e-mail, ligado ou desligado. */
export class AiMorningEmailDto {
  @IsBoolean()
  enabled: boolean;
}
