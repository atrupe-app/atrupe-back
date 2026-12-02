import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { companyThemeData } from './company-theme';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { transformPdfCompany } from '../sale/quotation/quotation-pdf.transformers';

// A cor da marca da empresa (02/12/2026): o front mandava
// personalization.theme e a API recusava o salvar inteiro com
// "property theme should not exist"
describe('cor da marca da empresa', () => {
  const tema = {
    engine: 1,
    brand: '#1D3F9E',
    accent: null,
    background: 'marca',
  };

  // As mesmas opções do pipe global (app.module.ts)
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const validar = (personalization: Record<string, unknown>) =>
    pipe.transform(
      { personalization },
      { type: 'body', metatype: UpdateCompanyDto },
    );

  describe('a validação do salvar', () => {
    it('aceita a cor no formato do front', async () => {
      const dto = await validar({ theme: tema });
      expect(dto.personalization.theme).toMatchObject(tema);
    });

    it('aceita a cor de apoio e um cinza de fundo', async () => {
      await expect(
        validar({
          theme: { ...tema, accent: '#F5A623', background: 'cz-ardosia' },
        }),
      ).resolves.toBeDefined();
    });

    it('aceita null, que apaga a cor salva', async () => {
      const dto = await validar({ theme: null });
      expect(dto.personalization.theme).toBeNull();
    });

    it.each([
      ['hex em minúsculas', { brand: '#1d3f9e' }],
      ['texto livre na cor', { brand: 'red;}body{display:none' }],
      ['fundo fora da lista', { background: 'url(javascript:alert(1))' }],
      ['versão do motor zero', { engine: 0 }],
      ['campo a mais', { extra: 'x' }],
    ])('recusa %s', async (_caso, mudanca) => {
      await expect(validar({ theme: { ...tema, ...mudanca } })).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('o que vai ao banco', () => {
    it('sem o campo, não mexe na cor', () => {
      expect(companyThemeData(undefined)).toBeUndefined();
    });

    it('null apaga a cor', () => {
      expect(companyThemeData(null)).toBe(Prisma.DbNull);
    });

    it('grava só as quatro entradas, com a cor de apoio nula por padrão', () => {
      expect(
        companyThemeData({
          engine: 1,
          brand: '#1D3F9E',
          background: 'malha',
        }),
      ).toEqual({
        engine: 1,
        brand: '#1D3F9E',
        accent: null,
        background: 'malha',
      });
    });
  });

  it('o PDF leva a cor da emissora, e nada sem cor', () => {
    const empresa = {
      name: 'x',
      cnpj: null,
      email: null,
      phone: null,
      mobile: null,
      siteUrl: null,
      logoUrl: null,
      textBeforeItems: null,
      textAfterItems: null,
      instagram: null,
      facebook: null,
      linkedin: null,
      address: [],
    };
    expect(transformPdfCompany({ ...empresa, theme: tema }).theme).toEqual(
      tema,
    );
    expect(transformPdfCompany(empresa).theme).toBeNull();
  });
});
