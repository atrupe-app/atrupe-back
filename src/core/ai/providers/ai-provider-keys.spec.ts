import { Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { EncryptionService } from '../../../shared/services/encryption.service';
import { sanitize } from '../../system-admin-audit/system-admin-audit.service';
import { UpdateAiProviderKeyDto } from '../dto/update-ai-provider-key.dto';
import { AiProviderKeys } from './ai-provider-keys';

describe('AiProviderKeys', () => {
  function make(env: Record<string, string> = {}, keyByte = 'ab') {
    const row: { value: any } = { value: null };
    const systemSetting = {
      findUnique: jest.fn(async () => (row.value ? { ...row } : null)),
      upsert: jest.fn(async ({ create }) => {
        row.value ??= create.value;
      }),
      update: jest.fn(async ({ data }) => {
        row.value = data.value;
      }),
    };
    const prisma: any = { systemSetting, $queryRaw: jest.fn() };
    prisma.$transaction = (run: any) => run(prisma);
    const encryption = new EncryptionService({
      get: (key: string) =>
        key === 'DATABASE_ENCRYPTION_KEYRING'
          ? JSON.stringify({ teste: keyByte.repeat(32) })
          : 'teste',
    } as any);
    encryption.onModuleInit();
    const open = (enc = encryption) =>
      new AiProviderKeys(
        { get: (key: string) => env[key] } as any,
        prisma,
        enc,
      );
    return { row, systemSetting, open };
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('grava cifrada, vale na hora e chega a outra API que lê o mesmo banco', async () => {
    const { row, open } = make({ 'ai.openai.apiKey': 'do-ambiente' });
    const keys = open();
    expect([keys.get('openai'), keys.source('openai')]).toEqual([
      'do-ambiente',
      'env',
    ]);

    await keys.save('openai', 'chave-do-painel');
    await keys.save('gemini', 'outra-chave');

    expect(JSON.stringify(row.value)).not.toContain('chave-do-painel');
    expect(keys.get('openai')).toBe('chave-do-painel');
    const other = open();
    await other.refresh();
    expect(other.get('openai')).toBe('chave-do-painel');
    expect(other.get('gemini')).toBe('outra-chave');
    expect(other.source('openai')).toBe('panel');
  });

  it('removida do painel, volta a valer a do ambiente', async () => {
    const { row, open } = make({ 'ai.openai.apiKey': 'do-ambiente' });
    const keys = open();
    await keys.save('openai', 'chave-do-painel');
    await keys.save('openai', null);
    expect(keys.get('openai')).toBe('do-ambiente');
    expect(row.value).toEqual({});
  });

  it('lê o banco no máximo a cada 30 segundos', async () => {
    jest.useFakeTimers();
    const { systemSetting, open } = make();
    const keys = open();
    await keys.refresh();
    await keys.refresh();
    expect(systemSetting.findUnique).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(31_000);
    await keys.refresh();
    expect(systemSetting.findUnique).toHaveBeenCalledTimes(2);
  });

  it('sem o banco, ou com a cifra de outro ambiente, não derruba o assistente', async () => {
    const { row, systemSetting, open } = make({
      'ai.anthropic.apiKey': 'do-ambiente',
    });
    await open().save('anthropic', 'chave-do-painel');
    const foreign = make({ 'ai.anthropic.apiKey': 'do-ambiente' }, 'cd');
    foreign.row.value = row.value;
    const keys = foreign.open();
    await keys.refresh();
    expect(keys.get('anthropic')).toBe('do-ambiente');

    systemSetting.findUnique.mockRejectedValueOnce(new Error('fora do ar'));
    await expect(open().refresh()).resolves.toBeUndefined();
  });
});

describe('UpdateAiProviderKeyDto', () => {
  const errors = (body: object) =>
    validateSync(plainToInstance(UpdateAiProviderKeyDto, body)).map(
      ({ property }) => property,
    );

  it('aceita a chave ou null, e pede a senha', () => {
    expect(errors({ apiKey: ' sk-teste-1234567 ', password: 's' })).toEqual([]);
    expect(errors({ apiKey: null, password: 's' })).toEqual([]);
    expect(errors({ password: 's' })).toEqual(['apiKey']);
    expect(errors({ apiKey: 'com espaço no meio', password: 's' })).toEqual([
      'apiKey',
    ]);
    expect(errors({ apiKey: null })).toEqual(['password']);
  });

  it('o registro do Super Admin esconde a chave e a senha', () => {
    expect(sanitize({ apiKey: 'sk-teste', password: 's' })).toEqual({
      apiKey: '[oculto]',
      password: '[oculto]',
    });
  });
});
