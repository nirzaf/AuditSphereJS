import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';

/** The production progress controller and session guard against a disposable database. */
export async function createProgressHttpApp(planning = false) {
  const { StaffSessionGuard, WorkspaceUiController, PlanningUiController, AuditCompletionUiController, NativeControlledCatalogueUiController, WorkprogramUiController, StaffSignInController, StaffSessionController, PortfolioUiController, CommercialDocumentDownloadController, PERIOD_UI_CONTROLLERS } = await import('@auditsphere/server');
  class ProgressHttpModule {}
  Module({ controllers: [WorkspaceUiController, ...(planning ? [PlanningUiController, AuditCompletionUiController, NativeControlledCatalogueUiController, WorkprogramUiController, StaffSignInController, StaffSessionController, PortfolioUiController, CommercialDocumentDownloadController, ...PERIOD_UI_CONTROLLERS] : [])], providers: [StaffSessionGuard] })(ProgressHttpModule);
  const app = await NestFactory.create(ProgressHttpModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'auth/{*splat}'] });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  if (!address || typeof address !== 'object') {
    await app.close();
    throw new Error('Progress HTTP fixture did not receive a listening address');
  }
  return { app, origin: `http://127.0.0.1:${address.port}` };
}
