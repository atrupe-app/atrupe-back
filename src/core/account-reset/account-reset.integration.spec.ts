import { PrismaClient } from '@prisma/client';
import { gunzipSync } from 'zlib';
import * as argon2 from 'argon2';
import { CompanyService } from '../company/company.service';
import { RESET_STEPS, delegateOf } from './account-reset.plan';
import { AccountResetService } from './account-reset.service';

/**
 * O "zerar" contra um Postgres de verdade, com as migrations aplicadas e o seed
 * global: as chaves estrangeiras, as tabelas de junção e o padrão de conta
 * nova só se comprovam no banco.
 *
 * Só roda com a variável apontando para um banco DESCARTÁVEL:
 *   docker run -d --name atrupe-reset-test -e POSTGRES_USER=test \
 *     -e POSTGRES_PASSWORD=test -e POSTGRES_DB=atrupe -p 55432:5432 postgres:14
 *   DATABASE_URL=postgresql://test:test@127.0.0.1:55432/atrupe npx prisma migrate deploy
 *   DATABASE_URL=postgresql://test:test@127.0.0.1:55432/atrupe npm run seed
 *   ACCOUNT_RESET_IT_DATABASE_URL=postgresql://test:test@127.0.0.1:55432/atrupe \
 *     npx jest src/core/account-reset/account-reset.integration.spec.ts
 */
const url = process.env.ACCOUNT_RESET_IT_DATABASE_URL;
const describeWithDb = url ? describe : describe.skip;

describeWithDb('zerar dados da conta — banco de verdade', () => {
  let prisma: PrismaClient;
  let companyService: CompanyService;
  let service: AccountResetService;
  let adminId: string;
  const run = Date.now();

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    // O padrão de conta nova só usa o banco; o resto do CompanyService não
    // entra aqui.
    companyService = new CompanyService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    service = new AccountResetService(prisma as any, companyService);
    const admin = await prisma.user.create({
      data: {
        name: 'Superadmin',
        email: `admin-${run}@teste.local`,
        password: await argon2.hash('senha-admin'),
      },
    });
    adminId = admin.id;
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  /** Uma conta como o cadastro cria, com documentos e lançamentos em cima. */
  async function seedCompany(tag: string) {
    const email = `${tag}-${run}@teste.local`;
    const user = await prisma.user.create({
      data: { name: `Dono ${tag}`, email, password: 'x' },
    });
    const company = await prisma.company.create({
      data: {
        name: `Empresa ${tag} ${run}`,
        cnpj: tag === 'A' ? '11111111000111' : '22222222000122',
        deliveryType: ['PICKUP'],
        ownerUserId: user.id,
      },
    });
    const employee = await prisma.employee.create({
      data: { companyId: company.id, userId: user.id },
    });
    await companyService.createDefaultItems(email, company.id);

    const plan = await prisma.plan.findFirst({ where: { planType: 'START' } });
    const customer = await prisma.customer.create({
      data: {
        name: tag,
        email,
        document: tag,
        asaasCustomerId: `cus_${tag}_${run}`,
        companyId: company.id,
      },
    });
    await prisma.subscription.create({
      data: {
        asaasSubscriptionId: `sub_${tag}_${run}`,
        customerId: customer.id,
        nextDueDate: new Date(),
        planId: plan!.id,
        value: 147,
        companyId: company.id,
        status: 'ACTIVE',
      },
    });

    const product = await prisma.product.findFirstOrThrow({
      where: { companyId: company.id },
    });
    const condition = await prisma.paymentCondition.findFirstOrThrow({
      where: { companyId: company.id },
    });
    const client = await prisma.client.findFirstOrThrow({
      where: { companyId: company.id },
    });
    const bank = await prisma.bankAccount.findFirstOrThrow({
      where: { companyId: company.id },
    });
    const supplier = await prisma.supplier.create({
      data: { name: `Fornecedor ${tag}`, companyId: company.id },
    });

    const quotation = await prisma.quotation.create({
      data: {
        companyId: company.id,
        sellerId: employee.id,
        clientId: client.id,
      },
    });
    await prisma.quotationProduct.create({
      data: { quotationId: quotation.id, productId: product.id },
    });
    await prisma.quotationPayment.create({
      data: {
        quotationId: quotation.id,
        paymentConditionId: condition.id,
        totalValue: 100,
      },
    });
    await prisma.order.create({ data: { quotationId: quotation.id } });
    const receivable = await prisma.receivable.create({
      data: {
        companyId: company.id,
        referenceDate: new Date(),
        quotationId: quotation.id,
        clientId: client.id,
      },
    });
    await prisma.receivableInstallment.create({
      data: {
        receivableId: receivable.id,
        installmentNumber: 1,
        dueDate: new Date(),
        amount: 100,
        bankAccountId: bank.id,
      },
    });
    const payable = await prisma.payable.create({
      data: {
        companyId: company.id,
        referenceDate: new Date(),
        totalAmount: 50,
        supplierId: supplier.id,
      },
    });
    await prisma.payableInstallment.create({
      data: {
        payableId: payable.id,
        installmentNumber: 1,
        dueDate: new Date(),
        amount: 50,
      },
    });
    const cash = await prisma.cashRegister.create({
      data: {
        companyId: company.id,
        bankAccountId: bank.id,
        openingDate: new Date(),
        openingBalance: 0,
      },
    });
    await prisma.transaction.create({
      data: { type: 'INCOME', cashRegisterId: cash.id },
    });
    await prisma.payroll.create({
      data: {
        month: 9,
        year: 2026,
        companyId: company.id,
        employeeId: employee.id,
      },
    });
    return { company, user, employee };
  }

  /** Quantas linhas cada passo do plano acharia nesta empresa. */
  async function snapshot(companyId: string) {
    const counts: Record<string, number> = {};
    for (const step of RESET_STEPS) {
      // O contato e o endereço têm dois passos (cliente e fornecedor)
      const key = `${step.group}:${step.model}`;
      const count = await (prisma as any)[delegateOf(step.model)].count({
        where: step.where(companyId),
      });
      counts[key] = (counts[key] ?? 0) + count;
    }
    counts['kept:Employee'] = await prisma.employee.count({
      where: { companyId },
    });
    counts['kept:Subscription'] = await prisma.subscription.count({
      where: { companyId, status: 'ACTIVE' },
    });
    counts['kept:Role'] = await prisma.role.count({ where: { companyId } });
    counts['kept:CfopConfig'] = await prisma.cfopConfig.count({
      where: { companyId },
    });
    return counts;
  }

  /** Os contadores das séries da empresa, sem repetir. */
  const budgetNumbers = async (companyId: string) => {
    const series = await prisma.saleSeries.findMany({ where: { companyId } });
    return [...new Set(series.map((s) => s.currentBudgetNumber))];
  };

  const sum = (counts: Record<string, number>, prefix: string) =>
    Object.entries(counts)
      .filter(([key]) => key.startsWith(prefix))
      .reduce((total, [, value]) => total + value, 0);

  it('zera os dados e mantém conta, acessos, assinatura, configurações e fiscal; a outra empresa fica intacta', async () => {
    const a = await seedCompany('A');
    const b = await seedCompany('B');
    await prisma.saleSeries.updateMany({
      where: { companyId: a.company.id },
      data: { currentBudgetNumber: 84 },
    });
    const beforeA = await snapshot(a.company.id);
    const beforeB = await snapshot(b.company.id);

    // Há o que apagar em cada grupo de dados.
    for (const prefix of [
      'documents:',
      'financial:',
      'registries:',
      'payroll:',
    ]) {
      expect(sum(beforeA, prefix)).toBeGreaterThan(0);
    }

    const result = await service.reset(
      a.company.id,
      { password: 'senha-admin', confirmation: ` empresa a ${run} ` },
      adminId,
    );

    const afterA = await snapshot(a.company.id);
    for (const prefix of [
      'documents:',
      'financial:',
      'registries:',
      'payroll:',
      'fiscal:',
    ]) {
      expect(sum(afterA, prefix)).toBe(0);
    }
    // Configurações ficam como estavam; acessos, assinatura e fiscal também.
    for (const key of Object.keys(beforeA).filter((k) =>
      k.startsWith('settings:'),
    )) {
      expect(afterA[key]).toBe(beforeA[key]);
    }
    for (const key of [
      'kept:Employee',
      'kept:Subscription',
      'kept:Role',
      'kept:CfopConfig',
    ]) {
      expect(afterA[key]).toBe(beforeA[key]);
    }
    // Sem a opção, a numeração dos orçamentos segue de onde parou.
    expect(await budgetNumbers(a.company.id)).toEqual([84]);
    expect(await prisma.company.count({ where: { id: a.company.id } })).toBe(1);
    expect(await prisma.user.count({ where: { id: a.user.id } })).toBe(1);

    // A outra empresa não perde nada.
    expect(await snapshot(b.company.id)).toEqual(beforeB);

    // A cópia guarda exatamente o que saiu.
    const record = await prisma.companyDataReset.findUniqueOrThrow({
      where: { id: result.resetId },
    });
    const backup = JSON.parse(
      gunzipSync(Buffer.from(record.backup!)).toString(),
    );
    expect(backup.rows.Quotation).toHaveLength(beforeA['documents:Quotation']);
    expect(backup.rows.Client).toHaveLength(beforeA['registries:Client']);
    expect(backup.rows.Product).toHaveLength(beforeA['registries:Product']);
    expect(result.total).toBe(
      ['documents:', 'financial:', 'registries:', 'payroll:'].reduce(
        (total, prefix) => total + sum(beforeA, prefix),
        0,
      ),
    );
    expect(
      await prisma.companyHistory.count({
        where: { companyId: a.company.id, action: 'DATA_RESET' },
      }),
    ).toBe(1);
  }, 120_000);

  it('voltar ao padrão de conta nova: troca as configurações pelas do cadastro', async () => {
    const a = await seedCompany('C');
    const before = await prisma.paymentCondition.findMany({
      where: { companyId: a.company.id },
      select: { id: true },
    });

    const result = await service.reset(
      a.company.id,
      {
        password: 'senha-admin',
        confirmation: `Empresa C ${run}`,
        restoreDefaults: true,
      },
      adminId,
    );

    expect(result.defaultsRestored).toBe(true);
    const after = await prisma.paymentCondition.findMany({
      where: { companyId: a.company.id },
      select: { id: true },
    });
    expect(after.length).toBe(before.length);
    expect(after.some((c) => before.some((b) => b.id === c.id))).toBe(false);
    // Os exemplos do cadastro voltam, como numa conta nova.
    expect(
      await prisma.saleSeries.count({ where: { companyId: a.company.id } }),
    ).toBeGreaterThan(0);
    expect(
      await prisma.quotation.count({ where: { companyId: a.company.id } }),
    ).toBe(0);
  }, 120_000);

  it('mantendo clientes e produtos: eles ficam inteiros, e o resto sai', async () => {
    const a = await seedCompany('E');
    const companyId = a.company.id;
    const client = await prisma.client.findFirstOrThrow({
      where: { companyId },
    });
    const supplier = await prisma.supplier.findFirstOrThrow({
      where: { companyId, name: 'Fornecedor E' },
    });
    const condition = await prisma.paymentCondition.findFirstOrThrow({
      where: { companyId },
    });

    // O cadastro completo do cliente, com um contato que também é do
    // fornecedor, e o que é só do fornecedor.
    await prisma.client.update({
      where: { id: client.id },
      data: { supplierId: supplier.id },
    });
    await prisma.clientPaymentCondition.upsert({
      where: {
        clientId_paymentConditionId: {
          clientId: client.id,
          paymentConditionId: condition.id,
        },
      },
      create: { clientId: client.id, paymentConditionId: condition.id },
      update: {},
    });
    const [shared, onlySupplier] = await Promise.all([
      prisma.contact.create({
        data: {
          name: 'Dos dois',
          clientId: client.id,
          supplierId: supplier.id,
        },
      }),
      prisma.contact.create({
        data: { name: 'Só do fornecedor', supplierId: supplier.id },
      }),
    ]);
    const [clientAddress, supplierAddress] = await Promise.all([
      prisma.address.create({
        data: { ownerId: client.id, ownerType: 'CLIENT', city: 'Joinville' },
      }),
      prisma.address.create({
        data: {
          supplierId: supplier.id,
          ownerType: 'SUPPLIER',
          city: 'Blumenau',
        },
      }),
    ]);
    await prisma.asset.create({
      data: {
        companyId,
        name: 'Plotter',
        purchaseValue: 1000,
        residualValue: 100,
        usefulLife: 60,
      },
    });

    const before = await snapshot(companyId);
    // O vínculo com o fornecedor é a única coisa que muda no cliente
    const clients = async () =>
      (
        await prisma.client.findMany({
          where: { companyId },
          orderBy: { id: 'asc' },
        })
      ).map((row) => ({ ...row, supplierId: null }));
    const products = () =>
      prisma.product.findMany({
        where: { companyId },
        orderBy: { id: 'asc' },
        include: { items: true, fiscalData: true },
      });
    const clientsBefore = await clients();
    const productsBefore = await products();

    const preview = await service.preview(companyId, {
      includeFiscalDocuments: false,
      restoreDefaults: false,
      keepClientsAndProducts: true,
      keepSuppliers: false,
      restartNumbering: false,
    });
    const result = await service.reset(
      companyId,
      {
        password: 'senha-admin',
        confirmation: `Empresa E ${run}`,
        keepClientsAndProducts: true,
      },
      adminId,
    );

    // Clientes e produtos ficam iguais, com o que depende deles.
    const after = await snapshot(companyId);
    for (const model of [
      'Client',
      'ClientPaymentCondition',
      'Product',
      'ProductItem',
      'Asset',
    ]) {
      expect(before[`registries:${model}`]).toBeGreaterThan(0);
      expect([model, after[`registries:${model}`]]).toEqual([
        model,
        before[`registries:${model}`],
      ]);
    }
    expect(await clients()).toEqual(clientsBefore);
    expect(await products()).toEqual(productsBefore);

    // O fornecedor sai com o que é só dele; o contato dos dois fica.
    expect(after['registries:Supplier']).toBe(0);
    expect(
      await prisma.contact.findUnique({ where: { id: onlySupplier.id } }),
    ).toBeNull();
    expect(
      await prisma.contact.findUniqueOrThrow({ where: { id: shared.id } }),
    ).toMatchObject({ clientId: client.id, supplierId: null });
    expect(
      await prisma.address.findUnique({ where: { id: supplierAddress.id } }),
    ).toBeNull();
    expect(
      await prisma.address.count({ where: { id: clientAddress.id } }),
    ).toBe(1);

    // O resto sai, e as configurações ficam.
    for (const prefix of ['documents:', 'financial:', 'payroll:']) {
      expect(sum(before, prefix)).toBeGreaterThan(0);
      expect(sum(after, prefix)).toBe(0);
    }
    expect(sum(after, 'settings:')).toBe(sum(before, 'settings:'));

    // A prévia prometeu o que a execução fez.
    expect(preview.kept.registries).toContainEqual({
      label: 'Clientes',
      count: clientsBefore.length,
    });
    expect(result.total).toBe(preview.totalToDelete);
  }, 120_000);

  it('mantendo também os fornecedores e recomeçando a numeração', async () => {
    const a = await seedCompany('F');
    const b = await seedCompany('G');
    const companyId = a.company.id;
    await prisma.saleSeries.updateMany({
      where: { companyId: { in: [companyId, b.company.id] } },
      data: { currentBudgetNumber: 84 },
    });
    const supplier = await prisma.supplier.findFirstOrThrow({
      where: { companyId, name: 'Fornecedor F' },
    });
    const condition = await prisma.paymentCondition.findFirstOrThrow({
      where: { companyId },
    });
    await prisma.supplierPaymentCondition.create({
      data: { supplierId: supplier.id, paymentConditionId: condition.id },
    });
    await prisma.contact.create({
      data: { name: 'Só do fornecedor', supplierId: supplier.id },
    });
    await prisma.address.create({
      data: {
        supplierId: supplier.id,
        ownerType: 'SUPPLIER',
        city: 'Blumenau',
      },
    });

    const before = await snapshot(companyId);
    const chosen = {
      keepClientsAndProducts: true,
      keepSuppliers: true,
      restartNumbering: true,
    };
    const preview = await service.preview(companyId, {
      includeFiscalDocuments: false,
      restoreDefaults: false,
      ...chosen,
    });
    const result = await service.reset(
      companyId,
      {
        password: 'senha-admin',
        confirmation: `Empresa F ${run}`,
        ...chosen,
      },
      adminId,
    );

    // Nenhum cadastro sai, e o resto sai.
    const after = await snapshot(companyId);
    for (const key of Object.keys(before).filter((k) =>
      k.startsWith('registries:'),
    )) {
      expect([key, after[key]]).toEqual([key, before[key]]);
    }
    for (const model of [
      'Supplier',
      'SupplierPaymentCondition',
      'Contact',
      'Address',
    ]) {
      expect(after[`registries:${model}`]).toBeGreaterThan(0);
    }
    for (const prefix of ['documents:', 'financial:', 'payroll:']) {
      expect(sum(before, prefix)).toBeGreaterThan(0);
      expect(sum(after, prefix)).toBe(0);
    }
    expect(result.total).toBe(preview.totalToDelete);

    // Só as séries desta empresa voltam ao zero, e a cópia guarda onde
    // estavam.
    expect(await budgetNumbers(companyId)).toEqual([0]);
    expect(await budgetNumbers(b.company.id)).toEqual([84]);
    const record = await prisma.companyDataReset.findUniqueOrThrow({
      where: { id: result.resetId },
    });
    expect(record.options).toMatchObject(chosen);
    const backup = JSON.parse(
      gunzipSync(Buffer.from(record.backup!)).toString(),
    );
    expect(backup.numbering.length).toBeGreaterThan(0);
    expect(
      backup.numbering.every((s: any) => s.currentBudgetNumber === 84),
    ).toBe(true);
  }, 120_000);

  it('senha errada ou nome errado não apagam nada', async () => {
    const a = await seedCompany('D');
    const before = await snapshot(a.company.id);

    await expect(
      service.reset(
        a.company.id,
        { password: 'errada', confirmation: `Empresa D ${run}` },
        adminId,
      ),
    ).rejects.toThrow('Senha do administrador incorreta');
    await expect(
      service.reset(
        a.company.id,
        { password: 'senha-admin', confirmation: 'Outra empresa' },
        adminId,
      ),
    ).rejects.toThrow('digite o nome da empresa');

    expect(await snapshot(a.company.id)).toEqual(before);
  }, 120_000);
});
