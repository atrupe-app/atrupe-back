import {
  transformPdfCompany,
  transformPdfClient,
  transformPdfContact,
  transformPdfQuotationInfo,
  transformPdfOrder,
  transformPdfQuotationItem,
  transformPdfDelivery,
  transformPdfPayment,
  transformPdfTotal,
  transformQuotationToPdfData,
  pdfDetailLevel,
  pdfStagesOf,
} from './quotation-pdf.transformers';

describe('QuotationPdfTransformers', () => {
  describe('transformPdfCompany', () => {
    it('should transform company data with address', () => {
      const company = {
        name: 'Test Company',
        cnpj: '12.345.678/0001-90',
        email: 'test@company.com',
        phone: '1133334444',
        mobile: '11999998888',
        siteUrl: 'https://company.com',
        logoUrl: 'https://company.com/logo.png',
        textBeforeItems: 'Before items text',
        textAfterItems: 'After items text',
        instagram: '@company',
        facebook: 'company',
        linkedin: 'company-inc',
        address: [
          {
            street: 'Test Street',
            number: '123',
            complement: 'Suite 1',
            neighborhood: 'Downtown',
            city: 'Test City',
            state: 'TS',
            zipcode: '12345-678',
          },
        ],
      };

      const result = transformPdfCompany(company);

      expect(result.name).toBe('Test Company');
      expect(result.cnpj).toBe('12.345.678/0001-90');
      expect(result.email).toBe('test@company.com');
      expect(result.phone).toBe('1133334444');
      expect(result.mobile).toBe('11999998888');
      expect(result.address).toEqual({
        street: 'Test Street',
        number: '123',
        complement: 'Suite 1',
        neighborhood: 'Downtown',
        city: 'Test City',
        state: 'TS',
        zipCode: '12345-678',
      });
      expect(result.socialNetworks).toEqual({
        instagram: '@company',
        facebook: 'company',
        linkedin: 'company-inc',
      });
    });

    it('should return null address when no address provided', () => {
      const company = {
        name: 'Test Company',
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

      const result = transformPdfCompany(company);

      expect(result.address).toBeNull();
    });

    describe('textos da proposta por série de venda', () => {
      const empresa = {
        name: 'Creativa',
        cnpj: null,
        email: null,
        phone: null,
        mobile: null,
        siteUrl: null,
        logoUrl: null,
        textBeforeItems: 'Segue abaixo conforme sua solicitação:',
        textAfterItems: '1) Crédito sujeito à aprovação;',
        instagram: null,
        facebook: null,
        linkedin: null,
        address: [],
      };
      const serie = (
        textBeforeItems: string | null,
        textAfterItems: string | null,
      ) => ({
        code: 'L1',
        title: 'Orçamento',
        proposalValidity: 10,
        textBeforeItems,
        textAfterItems,
      });

      it('usa os textos da série quando ela tem os seus', () => {
        const result = transformPdfCompany(
          empresa,
          serie('Proposta de locação:', 'Locação mínima de 30 dias.'),
        );

        expect(result.textBeforeItems).toBe('Proposta de locação:');
        expect(result.textAfterItems).toBe('Locação mínima de 30 dias.');
      });

      it('série sem texto usa o da empresa', () => {
        for (const vazio of [null, '', '  \n ']) {
          const result = transformPdfCompany(empresa, serie(vazio, vazio));

          expect(result.textBeforeItems).toBe(empresa.textBeforeItems);
          expect(result.textAfterItems).toBe(empresa.textAfterItems);
        }
      });

      it('cada texto cai para o da empresa por conta própria', () => {
        const result = transformPdfCompany(
          empresa,
          serie(null, 'Locação mínima de 30 dias.'),
        );

        expect(result.textBeforeItems).toBe(empresa.textBeforeItems);
        expect(result.textAfterItems).toBe('Locação mínima de 30 dias.');
      });

      it('orçamento sem série usa os textos da empresa', () => {
        expect(transformPdfCompany(empresa, null).textBeforeItems).toBe(
          empresa.textBeforeItems,
        );
        expect(transformPdfCompany(empresa).textAfterItems).toBe(
          empresa.textAfterItems,
        );
      });
    });
  });

  describe('transformPdfClient', () => {
    it('should transform PERSON client correctly', () => {
      const client = {
        name: 'John Doe',
        type: 'PERSON',
        cpf: '123.456.789-00',
        cnpj: null,
        phone: '11999999999',
        email: 'john@example.com',
        notes: 'Test notes',
        financialNotes: 'Financial notes',
        address: [
          {
            street: 'Client Street',
            number: '456',
            complement: null,
            neighborhood: 'Suburb',
            city: 'Client City',
            state: 'CS',
            zipcode: '98765-432',
          },
        ],
        contacts: [],
      };

      const result = transformPdfClient(client);

      expect(result?.document.type).toBe('CPF');
      expect(result?.document.value).toBe('123.456.789-00');
      expect(result?.address?.type).toBe('PRINCIPAL');
    });

    it('should transform COMPANY client correctly', () => {
      const client = {
        name: 'Test Corp',
        type: 'COMPANY',
        cpf: null,
        cnpj: '12.345.678/0001-90',
        phone: '11888888888',
        email: 'corp@example.com',
        notes: null,
        financialNotes: null,
        address: [],
        contacts: [],
      };

      const result = transformPdfClient(client);

      expect(result?.document.type).toBe('CNPJ');
      expect(result?.document.value).toBe('12.345.678/0001-90');
      expect(result?.address).toBeNull();
    });

    it('should return null for null client', () => {
      const result = transformPdfClient(null);
      expect(result).toBeNull();
    });
  });

  describe('transformPdfContact', () => {
    it('should transform selected quotation contact', () => {
      const contact = {
        name: 'Contact Person',
        phone: '11777777777',
        email: 'contact@example.com',
        notes: 'Primary contact',
      };

      const result = transformPdfContact(contact);

      expect(result).toEqual({
        name: 'Contact Person',
        phone: '11777777777',
        email: 'contact@example.com',
        notes: 'Primary contact',
      });
    });

    it('should return null when no contact is selected', () => {
      const result = transformPdfContact(null);
      expect(result).toBeNull();
    });
  });

  describe('transformPdfQuotationInfo', () => {
    it('should transform quotation info correctly', () => {
      const quotation = {
        id: 'test-id',
        companyId: 'company-id',
        clientId: 'client-id',
        quotationNumber: 12345,
        description: 'Test quotation',
        status: 'APPROVED',
        totalValue: 1000,
        createdAt: new Date('2026-01-15'),
        dueDate: new Date('2026-02-15'),
        approvedAt: new Date('2026-01-20'),
        finishedAt: null,
        company: {} as any,
        seller: {
          name: 'John Seller',
        },
        series: {
          code: 'A',
          title: 'Series A',
          proposalValidity: 15,
        },
        quotationProduct: [],
      };

      const result = transformPdfQuotationInfo(
        quotation,
        'https://example.com/employee-signature.png',
      );

      expect(result.number).toBe(12345);
      expect(result.seriesCode).toBe('A');
      expect(result.proposalValidity).toBe(15);
      expect(result.description).toBe('Test quotation');
      expect(result.seller.name).toBe('John Seller');
      expect(result.seller.signature).toBe(
        'https://example.com/employee-signature.png',
      );
      expect(result.status).toBe('APPROVED');
    });

    it('should default signature to null when no logged employee signature is provided', () => {
      const quotation = {
        id: 'test-id',
        companyId: 'company-id',
        clientId: 'client-id',
        quotationNumber: 12345,
        description: 'Test quotation',
        status: 'APPROVED',
        totalValue: 1000,
        createdAt: new Date('2026-01-15'),
        dueDate: new Date('2026-02-15'),
        approvedAt: new Date('2026-01-20'),
        finishedAt: null,
        company: {} as any,
        seller: { name: 'John Seller' },
        series: null,
        quotationProduct: [],
      };

      const result = transformPdfQuotationInfo(quotation);

      expect(result.seller.signature).toBeNull();
    });
  });
  describe('transformPdfOrder', () => {
    it('should transform order correctly', () => {
      const order = {
        id: 'order-id',
        createdAt: new Date('2026-01-20'),
        status: 'ACTIVE',
      };
      const approvedAt = new Date('2026-01-20');

      const result = transformPdfOrder(order, approvedAt);

      expect(result?.id).toBe('order-id');
      expect(result?.status).toBe('ACTIVE');
      expect(result?.approvedAt).toEqual(approvedAt);
    });

    it('should return null for null order', () => {
      const result = transformPdfOrder(null, null);
      expect(result).toBeNull();
    });
  });

  describe('transformPdfQuotationItem', () => {
    it('should transform quotation item correctly', () => {
      const item = {
        id: 'qp-id',
        productId: 'product-id',
        description: 'Test product',
        allowEditDescription: true,
        allowEditValues: false,
        technicalDescription: 'Tech desc',
        notes: 'Notes',
        discountType: 'PERCENTAGE',
        discount: 10,
        quantity: 2,
        finalValue: 180,
        imageUrl: null,
        product: {
          name: 'Product Name',
          imageUrl: 'https://example.com/product.png',
          technicalDescription: 'Original tech desc',
        },
        items: [
          {
            id: 'item-1',
            productItemId: 'pi-1',
            name: 'Item 1',
            quantity: 1,
            originalQuantity: 1,
            unitCost: 50,
            totalValue: 50,
            weight: 1,
            width: 10,
            height: 10,
            duration: null,
            length: 10,
            distance: null,
            volume: 1000,
          },
          {
            id: 'item-2',
            productItemId: 'pi-2',
            name: 'Item 2',
            quantity: 1,
            originalQuantity: 1,
            unitCost: 50,
            totalValue: 50,
            weight: 2,
            width: 20,
            height: 20,
            duration: null,
            length: 20,
            distance: null,
            volume: 8000,
          },
        ],
      };

      const result = transformPdfQuotationItem(item);

      expect(result.id).toBe('qp-id');
      expect(result.unitValue).toBe(100); // 50 + 50
      expect(result.totalValue).toBe(100); // 50 + 50
      expect(result.image.original).toBe(true);
      expect(result.product.compositions).toHaveLength(2);
    });

    it('leva a unidade do item para o PDF', () => {
      // Sem ela o PDF deduz a unidade pelas dimensões e trata como área o item
      // cobrado por unidade: a proposta saía em m² e por m², enquanto a tela
      // mostrava "un" e o valor por unidade.
      const item = {
        id: 'qp-id',
        productId: 'product-id',
        quantity: 1,
        totalValue: 750,
        finalValue: 750,
        product: { name: 'Adesivo', image: null },
        items: [
          {
            id: 'item-1',
            productItemId: 'pi-1',
            name: 'Adesivo',
            quantity: 1,
            originalQuantity: 1,
            unitCost: 750,
            totalValue: 750,
            width: 1000,
            height: 100,
            unitKind: 'UNITY',
          },
          {
            id: 'item-2',
            productItemId: 'pi-2',
            name: 'Lona',
            quantity: 1,
            originalQuantity: 1,
            unitCost: 0,
            totalValue: 0,
            width: 2000,
            height: 1000,
            unitKind: null,
          },
        ],
      };

      const result = transformPdfQuotationItem(item);

      expect(result.product.compositions[0].unitKind).toBe('UNITY');
      // Documento antigo, sem unidade gravada: o PDF deduz pelas dimensões.
      expect(result.product.compositions[1].unitKind).toBeNull();
    });

    it('should detect non-original image', () => {
      const item = {
        id: 'qp-id',
        productId: 'product-id',
        description: 'Test',
        allowEditDescription: false,
        allowEditValues: false,
        technicalDescription: null,
        notes: null,
        discountType: null,
        discount: 0,
        quantity: 1,
        finalValue: 100,
        imageUrl: 'https://example.com/custom.png',
        product: {
          name: 'Product',
          imageUrl: 'https://example.com/original.png',
          technicalDescription: null,
        },
        items: [],
      };

      const result = transformPdfQuotationItem(item);

      expect(result.image.original).toBe(false);
      expect(result.image.url).toBe('https://example.com/custom.png');
      expect(result.image.size).toBe('large'); // fallback when imageSize is null and not original
    });

    it('should use imageSize from database when available', () => {
      const item = {
        id: 'qp-id',
        productId: 'product-id',
        description: 'Test',
        allowEditDescription: false,
        allowEditValues: false,
        technicalDescription: null,
        notes: null,
        discountType: null,
        discount: 0,
        quantity: 1,
        finalValue: 100,
        imageUrl: 'https://example.com/custom.png',
        imageSize: 'small', // explicitly set to small
        product: {
          name: 'Product',
          imageUrl: 'https://example.com/original.png',
          technicalDescription: null,
        },
        items: [],
      };

      const result = transformPdfQuotationItem(item);

      expect(result.image.size).toBe('small');
    });

    it('should fallback to small for original images without imageSize', () => {
      const item = {
        id: 'qp-id',
        productId: 'product-id',
        description: 'Test',
        allowEditDescription: false,
        allowEditValues: false,
        technicalDescription: null,
        notes: null,
        discountType: null,
        discount: 0,
        quantity: 1,
        finalValue: 100,
        imageUrl: null,
        imageSize: null,
        product: {
          name: 'Product',
          imageUrl: 'https://example.com/original.png',
          technicalDescription: null,
        },
        items: [],
      };

      const result = transformPdfQuotationItem(item);

      expect(result.image.original).toBe(true);
      expect(result.image.size).toBe('small');
    });

    it('a ficha leva a contagem de folhas da variação com papel (Papéis no LITE)', () => {
      const item = {
        id: 'qp-7',
        productId: 'prod-1',
        quantity: 100,
        imageUrl: null,
        product: { name: 'Folheto', imageUrl: null },
        variation: {
          name: 'Couché 150 g',
          paper: {
            name: 'Couché 150 g',
            sheetWidth: 329,
            sheetHeight: 483,
            usableWidth: 319,
            usableHeight: 473,
          },
        },
        // A5 (148 × 210): 4 por folha no A3+
        items: [{ id: 'i-1', quantity: 100, width: 148, height: 210 }],
      };

      const result = transformPdfQuotationItem(item);

      expect(result.variation).toEqual({ name: 'Couché 150 g' });
      expect(result.sheetCount).toMatchObject({
        paperName: 'Couché 150 g',
        piecesPerSheet: 4,
        sheets: 25,
        warning: null,
      });
    });
  });

  describe('transformPdfDelivery', () => {
    it('should transform delivery info with supplier', () => {
      const deliveryInfo = {
        supplier: {
          name: 'Supplier Corp',
          cnpj: '11.111.111/0001-11',
          notes: 'Supplier notes',
          financialNotes: 'Financial notes',
        },
        daysAfterApproval: 5,
        estimatedDate: new Date('2026-02-01'),
        cost: 50,
        value: 75,
        notes: 'Delivery notes',
        clientAddressId: 'address-id',
        clientAddress: {
          type: 'DELIVERY',
          street: 'Delivery Street',
          number: '789',
          complement: 'Floor 2',
          neighborhood: 'Industrial',
          city: 'Delivery City',
          state: 'DC',
          zipcode: '11111-222',
        },
      };

      const result = transformPdfDelivery(deliveryInfo);

      expect(result?.supplier?.name).toBe('Supplier Corp');
      expect(result?.freightCost).toBe(50);
      expect(result?.freightPrice).toBe(75);
      expect(result?.clientAddress?.zipCode).toBe('11111-222');
    });

    it('should return null for null delivery info', () => {
      const result = transformPdfDelivery(null);
      expect(result).toBeNull();
    });
  });

  describe('transformPdfPayment', () => {
    it('should transform payment info with down payment', () => {
      const payment = {
        paymentCondition: {
          name: '30/60/90',
        },
        description: 'Payment description',
        quotationInstallment: [
          {
            id: 1,
            dueDate: new Date('2026-02-01'),
            value: 333.33,
            paymentCondition: { name: 'PIX' },
          },
          {
            id: 2,
            dueDate: new Date('2026-03-01'),
            value: 333.33,
            paymentCondition: { name: 'PIX' },
          },
          {
            id: 3,
            dueDate: new Date('2026-04-01'),
            value: 333.34,
            paymentCondition: { name: 'PIX' },
          },
        ],
        downPayment: 100,
        downPaymentDueDate: new Date('2026-01-25'),
        downPaymentAdditionalFee: 0,
        downPaymentConditionId: 'cond-id',
        downPaymentCondition: {
          id: 'cond-id',
          name: 'PIX Antecipado',
          paymentMethod: { name: 'PIX' },
        },
      };

      const result = transformPdfPayment(payment);

      expect(result?.condition).toBe('30/60/90');
      expect(result?.totalInstallments).toBe(3);
      expect(result?.hasDownPayment).toBe(true);
      expect(result?.downPayment?.amount).toBe(100);
    });

    it('should return null for null payment', () => {
      const result = transformPdfPayment(null);
      expect(result).toBeNull();
    });
  });

  describe('transformPdfTotal', () => {
    it('should calculate totals correctly', () => {
      const quotation = {
        id: 'test',
        companyId: 'comp',
        clientId: 'client',
        quotationNumber: 1,
        description: null,
        status: 'DRAFT',
        totalValue: 1000,
        createdAt: new Date(),
        dueDate: null,
        approvedAt: null,
        finishedAt: null,
        company: {} as any,
        seller: { name: null },
        quotationProduct: [],
        quotationPayment: {
          discountTotal: 100,
        },
      };

      const result = transformPdfTotal(quotation);

      expect(result.subtotal).toBe(1000);
      expect(result.totalDiscount).toBe(100);
      expect(result.finalTotal).toBe(900);
    });
  });

  describe('transformQuotationToPdfData', () => {
    it('should combine all transformations', () => {
      const quotation = {
        id: 'test-id',
        companyId: 'company-id',
        clientId: 'client-id',
        quotationNumber: 1,
        description: 'Test',
        status: 'DRAFT',
        totalValue: 1000,
        createdAt: new Date(),
        dueDate: null,
        approvedAt: null,
        finishedAt: null,
        company: {
          name: 'Company',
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
        },
        client: null,
        seller: { name: 'Seller' },
        series: null,
        order: null,
        quotationProduct: [],
        deliveryInfo: null,
        quotationPayment: null,
      };

      const result = transformQuotationToPdfData(quotation, ['PIX', 'Boleto']);

      expect(result.company.name).toBe('Company');
      expect(result.client).toBeNull();
      expect(result.quotation.number).toBe(1);
      expect(result.quotationItems).toHaveLength(0);
      expect(result.delivery).toBeNull();
      expect(result.payment).toBeNull();
    });

    it('o PDF sai com o texto da série do orçamento', () => {
      const quotation = {
        id: 'test-id',
        companyId: 'company-id',
        clientId: null,
        quotationNumber: 7,
        description: null,
        status: 'DRAFT',
        totalValue: 0,
        createdAt: new Date(),
        dueDate: null,
        approvedAt: null,
        finishedAt: null,
        company: {
          name: 'Company',
          cnpj: null,
          email: null,
          phone: null,
          mobile: null,
          siteUrl: null,
          logoUrl: null,
          textBeforeItems: 'Texto da empresa antes',
          textAfterItems: 'Texto da empresa depois',
          instagram: null,
          facebook: null,
          linkedin: null,
          address: [],
        },
        client: null,
        seller: { name: 'Seller' },
        series: {
          code: 'L1',
          title: 'Orçamento',
          proposalValidity: 10,
          textBeforeItems: 'Texto da série antes',
          textAfterItems: null,
        },
        order: null,
        quotationProduct: [],
        deliveryInfo: null,
        quotationPayment: null,
      };

      const result = transformQuotationToPdfData(quotation);

      expect(result.company.textBeforeItems).toBe('Texto da série antes');
      expect(result.company.textAfterItems).toBe('Texto da empresa depois');
    });
  });

  describe('detalhamento da proposta (IP-12, Fase 4.6)', () => {
    it('o nível pela permissão de valores e pelo recurso do plano', () => {
      const both = { values: true, itemDetails: true };
      expect(pdfDetailLevel(undefined, both)).toBe('valores');
      expect(pdfDetailLevel('lista', both)).toBe('lista');
      expect(pdfDetailLevel('valores', { ...both, values: false })).toBe(
        'lista',
      );
      expect(pdfDetailLevel('valores', { ...both, itemDetails: false })).toBe(
        'resumo',
      );
    });

    it('nos valores, as etapas repartem o valor do produto pelo peso e somam ele', () => {
      const qp = {
        finalValue: 10000,
        linesTotal: 1000,
        snapshot: {
          data: {
            stages: [
              {
                name: 'Impressão',
                sector: 'Impressão',
                sale: 2,
                cost: 50,
                lines: [{ resource: 'Lona', quantity: 2, unit: 'm²' }],
              },
              {
                name: 'Vazia',
                sector: 'Acabamento',
                sale: 0,
                cost: 0,
                lines: [],
              },
              {
                name: 'Instalação',
                sector: 'Instalação',
                sale: 1,
                cost: 30,
                lines: [{ name: 'Mão de obra', quantity: 60, unit: 'min' }],
              },
            ],
          },
        },
      };
      const stages = pdfStagesOf(qp, { detailLevel: 'valores', values: true });
      expect(
        stages.map((stage) => [
          stage.name,
          (stage as { price?: number }).price,
        ]),
      ).toEqual([
        ['Impressão', 6000],
        ['Instalação', 3000],
      ]);
      expect(stages[0].items).toEqual([
        { name: 'Lona', quantity: 2, unit: 'm²' },
      ]);
      expect(JSON.stringify(stages)).not.toContain('cost');
      expect(
        pdfStagesOf(qp, { detailLevel: 'lista', values: true })[0],
      ).not.toHaveProperty('price');
      expect(pdfStagesOf(qp, { detailLevel: 'resumo', values: true })).toEqual(
        [],
      );
    });
  });
});
