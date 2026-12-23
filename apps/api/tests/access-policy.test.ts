import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { AccessPolicyGuard, Public } from '@auditsphere/server';
import { Controller, Get, Logger, Module, type ExecutionContext } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';

const reached: string[] = [];
class Fixture {
  undeclared() { reached.push('undeclared'); return { ok: true }; }
  open() { reached.push('open'); return { ok: true }; }
}
Controller('fixture')(Fixture);
Get('undeclared')(Fixture.prototype, 'undeclared', Object.getOwnPropertyDescriptor(Fixture.prototype, 'undeclared')!);
Get('open')(Fixture.prototype, 'open', Object.getOwnPropertyDescriptor(Fixture.prototype, 'open')!);
Public('Test fixture.')(Fixture.prototype, 'open', Object.getOwnPropertyDescriptor(Fixture.prototype, 'open')!);
class FixtureModule {}
Module({ controllers: [Fixture], providers: [{ provide: APP_GUARD, useClass: AccessPolicyGuard }] })(FixtureModule);

describe('deny by default', () => {
  let app: NestFastifyApplication;
  const logged: string[] = [];
  const write = (message: unknown) => { logged.push(String(message)); };

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(FixtureModule, new FastifyAdapter(), { logger: false });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    Logger.overrideLogger({ log: write, error: write, warn: write });
  });
  afterAll(async () => { Logger.overrideLogger(false); await app?.close(); });

  it('refuses a route without a policy before its handler runs, and logs names only', async () => {
    const server = app.getHttpAdapter().getInstance();
    const response = await server.inject({ method: 'GET', url: '/fixture/undeclared?token=query-secret',
      headers: { cookie: 'session=cookie-secret', authorization: 'Bearer header-secret' } });
    expect(response.statusCode).toBe(403);
    expect(reached).toEqual([]);
    expect(logged.join('\n')).toContain('Refused Fixture.undeclared');
    expect(logged.join('\n')).not.toContain('secret');
  });

  it('serves a declared public route', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/fixture/open' });
    expect(response.statusCode).toBe(200);
    expect(reached).toEqual(['open']);
  });

  it('leaves gateways to their own authentication and refuses any other transport', () => {
    const guard = new AccessPolicyGuard();
    const context = (type: string) => ({ getType: () => type, getClass: () => Fixture,
      getHandler: () => Fixture.prototype.undeclared }) as unknown as ExecutionContext;
    expect(guard.canActivate(context('ws'))).toBe(true);
    expect(() => guard.canActivate(context('rpc'))).toThrow('Access is not permitted');
  });
});
