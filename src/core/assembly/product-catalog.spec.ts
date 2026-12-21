import { GUARDS_METADATA } from '@nestjs/common/constants';
import { HAS_PERMISSION_KEY } from '../auth/abac/has-permission.decorator';
import { valuesRuleOf } from '../auth/abac/values-visibility.interceptor';
import { FeatureGuard } from '../plan/guards/feature.guard';
import { ProductCatalogController } from './product-catalog.controller';
import { ProductCatalogService } from './product-catalog.service';
import { soldItemsWhere } from '../product/product.service';

/**
 * Onde o produto é usado e duplicar: sem recurso de plano na rota; a
 * composição só vai na cópia com a base de custos.
 */
describe('ProductCatalogController', () => {
  const handler = (name: keyof ProductCatalogController) =>
    ProductCatalogController.prototype[name] as object;

  it('as rotas não pedem recurso de plano', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, ProductCatalogController),
    ).not.toContain(FeatureGuard);
  });

  it('onde é usado pede editar; duplicar pede criar', () => {
    expect(Reflect.getMetadata(HAS_PERMISSION_KEY, handler('usage'))).toEqual({
      action: 'edit',
      resource: 'product_settings:products',
    });
    expect(
      Reflect.getMetadata(HAS_PERMISSION_KEY, handler('duplicate')),
    ).toEqual({ action: 'create', resource: 'product_settings:products' });
  });

  it('a resposta do duplicar passa pelo helper de valores, como o produto', () => {
    expect(
      valuesRuleOf(handler('duplicate'), ProductCatalogController),
    ).toEqual(expect.objectContaining({ fields: expect.any(Set) }));
  });
});

describe('ProductCatalogService', () => {
  it('duplicar pede nome e confere a empresa', async () => {
    const prisma = {
      product: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new ProductCatalogService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await expect(service.duplicate('c-1', 'pr-1', '  ')).rejects.toThrow(
      'Informe o nome do produto',
    );
    await expect(service.duplicate('c-1', 'pr-1', 'Cópia')).rejects.toThrow(
      'Produto não encontrado',
    );
    expect(prisma.product.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pr-1', companyId: 'c-1' } }),
    );
  });

  // 21/12/2026: a cópia do produto de gráfica nascia Padrão, com as
  // combinações sem as cores e sem os complementos
  it('duplicar o produto de gráfica mantém o tipo, as cores e os complementos', async () => {
    const tx = {
      product: { create: jest.fn().mockResolvedValue({ id: 'novo' }) },
      productVariation: { create: jest.fn().mockResolvedValue({ id: 'v-2' }) },
      productComplement: { createMany: jest.fn() },
      productPriceTier: { createMany: jest.fn() },
    };
    const prisma = {
      product: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pr-1',
          code: 'FOLD',
          structure: 'SHEET',
          bleedMm: 3,
          setupSheets: 2,
          freePieceSize: true,
          minQuantity: 10,
          isComplement: false,
          items: [],
          fiscalData: null,
          stRules: [],
          priceTiers: [],
          variations: [
            {
              id: 'v-1',
              name: 'Couché · 4x0',
              unitPrice: 150,
              position: 0,
              paperId: 'p-1',
              colors: '4x0',
            },
          ],
          complements: [{ complementId: 'comp-1', position: 0 }],
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)),
    };
    const service = new ProductCatalogService(
      prisma as any,
      {} as any,
      { findOne: jest.fn().mockResolvedValue({ id: 'novo' }) } as any,
      { hasFeature: jest.fn().mockResolvedValue(false) } as any,
    );

    await service.duplicate('c-1', 'pr-1', 'Folder (cópia)');

    expect(tx.product.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          structure: 'SHEET',
          bleedMm: 3,
          setupSheets: 2,
          freePieceSize: true,
          minQuantity: 10,
        }),
      }),
    );
    expect(tx.productVariation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ paperId: 'p-1', colors: '4x0' }),
      }),
    );
    expect(tx.productComplement.createMany).toHaveBeenCalledWith({
      data: [{ productId: 'novo', complementId: 'comp-1', position: 0 }],
    });
  });

  // A trava do tipo (25/11/2026): a tela e o PATCH contam igual
  it('onde é usado conta os itens vendidos pelo mesmo filtro da trava', async () => {
    const prisma = {
      product: { findFirst: jest.fn().mockResolvedValue({ id: 'pr-1' }) },
      assemblyBlock: { findMany: jest.fn().mockResolvedValue([]) },
      quotationProduct: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(2),
      },
    };
    const service = new ProductCatalogService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const result = await service.usage('c-1', 'pr-1');
    expect(prisma.quotationProduct.count).toHaveBeenCalledWith({
      where: soldItemsWhere('c-1', 'pr-1'),
    });
    expect(result.soldCount).toBe(2);
  });
});
