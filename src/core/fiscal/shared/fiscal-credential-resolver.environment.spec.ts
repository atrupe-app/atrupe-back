import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { FiscalEnvironment } from '@prisma/client';
import { FiscalCredentialResolverService } from './fiscal-credential-resolver.service';
import { FiscalRolloutPolicyService } from './fiscal-rollout-policy.service';
import { PrismaService } from '../../../config/prisma/prisma.service';
import { EncryptionService } from '../../../shared/services/encryption.service';

describe('FiscalCredentialResolverService.resolveEnvironmentFromConfig', () => {
  let service: FiscalCredentialResolverService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FiscalCredentialResolverService,
        { provide: PrismaService, useValue: {} },
        { provide: EncryptionService, useValue: { decrypt: jest.fn() } },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: FiscalRolloutPolicyService, useValue: {} },
      ],
    }).compile();

    service = module.get(FiscalCredentialResolverService);
  });

  it.each([null, undefined])(
    'sem emissor configurado (%s), responde homologação em vez de quebrar',
    (config) => {
      for (const docType of ['NFE', 'NFSE', 'NFCE', undefined] as const) {
        expect(service.resolveEnvironmentFromConfig(config, docType)).toBe(
          FiscalEnvironment.HOMOLOGACAO,
        );
      }
    },
  );

  it('com emissor, segue a precedência de sempre', () => {
    const config = {
      activeEnvironment: 'HOMOLOGACAO',
      activeEnvironmentNfe: 'PRODUCAO',
      activeEnvironmentNfse: null,
      activeEnvironmentNfce: null,
      environment: null,
      ambiente: null,
    };

    expect(service.resolveEnvironmentFromConfig(config, 'NFE')).toBe(
      FiscalEnvironment.PRODUCAO,
    );
    expect(service.resolveEnvironmentFromConfig(config, 'NFSE')).toBe(
      FiscalEnvironment.HOMOLOGACAO,
    );
    expect(service.resolveEnvironmentFromConfig({ ambiente: 1 }, 'NFCE')).toBe(
      FiscalEnvironment.PRODUCAO,
    );
    expect(service.resolveEnvironmentFromConfig({}, 'NFE')).toBe(
      FiscalEnvironment.HOMOLOGACAO,
    );
  });
});
