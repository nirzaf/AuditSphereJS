import assert from 'node:assert/strict';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttpSecurity, createFastifyAdapter } from '../src/http-security.js';

export async function startPracticeProfitLossHttpFixture() {
  const { InternalIdentityGuard, PracticeFirmController } = await import('@auditsphere/server');
  class ProfitLossHttpModule {}
  Module({ controllers: [PracticeFirmController], providers: [InternalIdentityGuard] })(ProfitLossHttpModule);
  const app = await NestFactory.create<NestFastifyApplication>(ProfitLossHttpModule, createFastifyAdapter(), { logger: false });
  try {
    await configureHttpSecurity(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://localhost:4200' });
    app.setGlobalPrefix('api/v1');
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    return { base: `http://127.0.0.1:${address.port}/api/v1/firm/practice/reports/profit-loss`, close: () => app.close() };
  } catch (error) {
    await app.close();
    throw error;
  }
}
