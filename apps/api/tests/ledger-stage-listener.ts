import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

const url = new URL(process.env.DATABASE_URL ?? '');
if (!process.send || process.env.NODE_ENV !== 'test' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.username !== 'auditsphere_api' || process.env.MIGRATION_DATABASE_URL || process.env.WORKER_DATABASE_URL)
  throw new Error('Expected isolated ledger API role');

const { db, StaffSessionGuard, PERIOD_UI_CONTROLLERS } = await import('@auditsphere/server');
class LedgerTestModule {}
Module({ controllers: [...PERIOD_UI_CONTROLLERS], providers: [StaffSessionGuard] })(LedgerTestModule);
const app = await NestFactory.create<NestFastifyApplication>(LedgerTestModule, createFastifyAdapter(), { logger: false });
await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
await app.listen(0, '127.0.0.1');
process.once('disconnect', async () => {
  await app.close();
  await db.$disconnect();
});
process.send(await app.getUrl());
