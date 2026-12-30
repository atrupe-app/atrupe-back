import 'dotenv/config';
// import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SchedulerRegistry } from '@nestjs/schedule';
import {
  JOBS_KEPT_ON_BETA,
  scheduledJobsEnabled,
  stopScheduledJobs,
} from './shared/utils/scheduled-jobs';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './filters/http-exception.filter';
import { ConfigService } from '@nestjs/config';
import * as compression from 'compression';
import helmet from 'helmet';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as packageJson from '../package.json';

async function bootstrap() {
  // rawBody: o robô do atendimento assina o corpo exato da requisição
  // (src/core/atendimento); o JSON continua chegando em req.body como antes.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  // O contexto do robô do atendimento (instruções e conhecimento) passa de
  // 100 kB, o limite padrão do JSON.
  app.useBodyParser('json', { limit: '1mb' });

  app.use(compression());
  app.use(helmet());

  const config: ConfigService = app.get(ConfigService);
  const port: number = config.get<number>('PORT');
  const appEnv = config.get<string>('APP_ENV') || 'development';

  // CORS: read allowed origins from env, fallback to * in dev
  const corsOrigins = config.get<string>('CORS_ORIGINS');
  app.enableCors({
    origin: corsOrigins ? corsOrigins.split(',').map((o) => o.trim()) : '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    credentials: true,
    // Sem isto o navegador esconde os headers customizados do front
    // (exportacao de XML avisa notas faltantes por header).
    exposedHeaders: ['Content-Disposition', 'X-Nfe-Total', 'X-Nfe-Missing-Xml'],
  });

  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger fechado por padrão (segurança de outubro de 2026): o homolog roda
  // com APP_ENV=development e deixava /doc aberto sem login. Só abre com
  // SWAGGER_ENABLED=true, e nunca em produção
  const swaggerEnabled =
    appEnv !== 'production' && config.get<string>('SWAGGER_ENABLED') === 'true';
  if (swaggerEnabled) {
    const doc = new DocumentBuilder()
      .setTitle('Atrupe - API Documentação')
      .setDescription('Documentação da API para o projeto Atrupe')
      .setVersion(packageJson.version)
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, doc);
    document.tags.sort((a, b) => a.name.localeCompare(b.name));

    SwaggerModule.setup('doc', app, document);
  }

  // API da versão beta: as rotinas agendadas já rodam na API de sempre, no
  // mesmo banco, e aqui param (ver shared/utils/scheduled-jobs). O init
  // registra e liga as rotinas; elas param antes de a API aceitar requisição.
  if (!scheduledJobsEnabled(config.get<string>('SCHEDULED_JOBS_ENABLED'))) {
    await app.init();
    const stopped = stopScheduledJobs(
      app.get(SchedulerRegistry),
      JOBS_KEPT_ON_BETA,
    );
    Logger.warn(
      `Rotinas agendadas desligadas (SCHEDULED_JOBS_ENABLED=false): ${stopped} paradas. Continuam: ${JOBS_KEPT_ON_BETA.join(', ')}.`,
      'Bootstrap',
    );
  }

  await app.listen(port || 5000);
}
bootstrap();
