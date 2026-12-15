import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { MaterialityController, PlanningUiController, StaffSessionGuard } from '@auditsphere/server';

class MaterialityTestModule {}
Module({ controllers: [MaterialityController, PlanningUiController], providers: [StaffSessionGuard] })(MaterialityTestModule);

export async function materialityHttpFixture() {
  const app = await NestFactory.create<NestFastifyApplication>(MaterialityTestModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api/v1', { exclude: ['api/ui/{*splat}'] });
  await app.init();
  return app;
}
