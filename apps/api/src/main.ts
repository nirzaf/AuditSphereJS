import 'reflect-metadata';
import 'dotenv/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { RealtimeModule, RuntimeModule, Readiness, installRealtimeRedisAdapter, readConfiguration, CorrelationContextInterceptor, Microsoft365Module, GovernanceModule, CommercialModule, ReportingModule, PracticeModule, FieldworkModule, AccessModule, IdentityModule, DocumentsModule, PlatformHttpModule } from '@auditsphere/server';
import { configureHttpSecurity, createFastifyAdapter } from './http-security.js';
import { OperationsModule } from './operations.module.js';
import { serveWebFiles } from './web-files.js';
export { createFastifyAdapter, createRequestId } from './http-security.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

@Module({ imports: [
  RuntimeModule,
  RealtimeModule,
  Microsoft365Module,
  GovernanceModule,
  CommercialModule,
  ReportingModule,
  PracticeModule,
  FieldworkModule,
  AccessModule,
  IdentityModule,
  DocumentsModule,
  PlatformHttpModule,
  OperationsModule,
] })
export class AppModule {}

const byName = <T extends object>(record: T) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) as T;

/** Paths, operations and component schemas are listed by name, so the document does not depend on module registration order. */
export function createOpenApiDocument(app: NestFastifyApplication) {
  const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('AuditSphere').setVersion('0.1').addBearerAuth().build());
  document.paths = byName(Object.fromEntries(Object.entries(document.paths).map(([path, item]) => [path, byName(item)])));
  if (document.components?.schemas) document.components.schemas = byName(document.components.schemas);
  return document;
}

export async function configureApiHttp(app: NestFastifyApplication, config = readConfiguration()): Promise<void> {
  await configureHttpSecurity(app, config);
  if (config.WEB_ROOT) await serveWebFiles(app, config.WEB_ROOT);
  app.useGlobalInterceptors(new CorrelationContextInterceptor());
  if (config.NODE_ENV !== 'production') SwaggerModule.setup('api/docs', app, createOpenApiDocument(app));
}

export async function main() {
  const config = readConfiguration();
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createFastifyAdapter(config.TRUSTED_PROXIES));
  await installRealtimeRedisAdapter(app, config.REDIS_URL);
  app.enableShutdownHooks();
  await configureApiHttp(app, config);
  const readiness = await app.get(Readiness).assertRequired();
  if (readiness.status === 'degraded') console.error(JSON.stringify({ event: 'startup.degraded', service: 'auditsphere-api', dependencies: readiness.dependencies, alerts: readiness.alerts }));
  await app.listen(config.PORT, config.HOST);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
