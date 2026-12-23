import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

/**
 * Test-only HTTP fixture for AC-54: mounts the real early-lock interface controller and the real
 * lifecycle API controller with their production guards, exactly as the API process composes
 * them (global api/v1 prefix with the api/ui exception). Controllers are loaded after the test
 * points DATABASE_URL at its disposable PostgreSQL instance, so the server db pool is not
 * created from the ambient environment. No production code is changed or replaced.
 */
export async function createAc54HttpApp(): Promise<{ app: NestFastifyApplication; origin: string }> {
  const { EarlyLockUiController, GovernanceController, GovernanceServicesModule, StaffSessionGuard, InternalGuard } = await import('@auditsphere/server');
  class Ac54HttpModule {}
  Module({ imports: [GovernanceServicesModule], controllers: [EarlyLockUiController, GovernanceController], providers: [StaffSessionGuard, InternalGuard] })(Ac54HttpModule);
  const app = await NestFactory.create<NestFastifyApplication>(Ac54HttpModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'auth/{*splat}'] });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  if (!address || typeof address !== 'object') {
    await app.close();
    throw new Error('AC-54 HTTP fixture did not receive a listening address');
  }
  return { app, origin: `http://127.0.0.1:${address.port}` };
}
