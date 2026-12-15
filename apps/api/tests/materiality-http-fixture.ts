import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { MaterialityController } from '@auditsphere/server';

class MaterialityTestModule {}
Module({ controllers: [MaterialityController] })(MaterialityTestModule);

export async function materialityHttpFixture() {
  const app = await NestFactory.create<NestFastifyApplication>(MaterialityTestModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.init();
  return app;
}
