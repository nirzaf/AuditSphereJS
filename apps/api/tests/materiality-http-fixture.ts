import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { MaterialityController, PERIOD_UI_CONTROLLERS, StaffSessionController, PortfolioUiController, WorkspaceUiController, PlanningUiController, StaffSessionGuard } from '@auditsphere/server';

class MaterialityTestModule {}
Module({ controllers: [MaterialityController, ...PERIOD_UI_CONTROLLERS, StaffSessionController, PortfolioUiController, WorkspaceUiController, PlanningUiController], providers: [StaffSessionGuard] })(MaterialityTestModule);

export async function materialityHttpFixture() {
  const app = await NestFactory.create<NestFastifyApplication>(MaterialityTestModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api/v1', { exclude: ['api/ui/{*splat}'] });
  await app.init();
  return app;
}
