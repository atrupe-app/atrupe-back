import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AiNoticeMarkDto } from './ai-notice.dto';

describe('AiNoticeMarkDto', () => {
  const errors = (body: unknown) =>
    validateSync(plainToInstance(AiNoticeMarkDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).length;
  const item = { key: 'receivables_overdue', refs: ['0123456789'] };

  it('aceita o aviso com as marcas que vieram no resumo', () => {
    expect(errors({ action: 'resolved', items: [item] })).toBe(0);
  });

  it.each([
    ['ação que não existe', { action: 'apagar', items: [item] }],
    [
      'aviso que não existe',
      { action: 'seen', items: [{ ...item, key: 'outro' }] },
    ],
    [
      'marca fora do formato',
      { action: 'seen', items: [{ ...item, refs: ['<script>'] }] },
    ],
    ['aviso sem marca', { action: 'seen', items: [{ ...item, refs: [] }] }],
    ['lista vazia', { action: 'seen', items: [] }],
  ])('recusa %s', (_caso, body) => {
    expect(errors(body)).toBeGreaterThan(0);
  });
});
