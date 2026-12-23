import { NestFactory, ModulesContainer } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/**
 * Every HTTP route the API registers, read from the running Nest application: the Fastify route table says what can be
 * reached, and the controller metadata says which handler serves it and which guards it declares.
 */
export type InventoryRoute = { method: string; path: string; controller: string; handler: string; guards: string[] };

/** Nest's RequestMethod enum, in declaration order. */
const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];
const reflect = Reflect as unknown as { getMetadata(key: string, target: object): unknown };

const segments = (value: unknown): string[] => (Array.isArray(value) ? value : [value ?? '']).map(String);
const join = (...parts: string[]) => '/' + parts.flatMap(part => part.split('/')).filter(Boolean).join('/');
const names = (metadata: unknown) => ((metadata as object[] | undefined) ?? [])
  .map(guard => typeof guard === 'function' ? (guard as { name: string }).name : guard.constructor.name);

export async function startedApi() {
  process.env['NODE_ENV'] ??= 'test';
  // Scanning routes opens no connection; these only let the modules load.
  process.env['DATABASE_URL'] ??= 'postgresql://inventory:inventory@127.0.0.1:5432/auditsphere_inventory';
  process.env['REDIS_URL'] ??= 'redis://127.0.0.1:6379';
  const api = await import('../src/main.js');
  const app = await NestFactory.create<NestFastifyApplication>(api.AppModule, api.createFastifyAdapter(), { logger: false });
  const registered: Array<{ method: string; path: string }> = [];
  app.getHttpAdapter().getInstance().addHook('onRoute', route => {
    for (const method of segments(route.method)) registered.push({ method, path: route.url });
  });
  await api.configureApiHttp(app, { NODE_ENV: 'test', WEB_ORIGIN: 'http://127.0.0.1:4200' } as Parameters<typeof api.configureApiHttp>[1]);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return { app, registered, modules: app.get(ModulesContainer) };
}

function declaredRoutes(modules: ModulesContainer) {
  const seen = new Set<object>();
  const routes: Array<Omit<InventoryRoute, 'path'> & { local: string }> = [];
  for (const module of modules.values()) for (const wrapper of module.controllers.values()) {
    const controller = wrapper.metatype as (new (...args: never[]) => object) | undefined;
    if (!controller || seen.has(controller)) continue;
    seen.add(controller);
    const handled = new Set<string>();
    for (let proto: object | null = controller.prototype as object; proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto) as object | null) {
      for (const handler of Object.getOwnPropertyNames(proto)) {
        const fn = Object.getOwnPropertyDescriptor(proto, handler)?.value as unknown;
        if (typeof fn !== 'function' || handled.has(handler)) continue;
        const method = reflect.getMetadata('method', fn) as number | undefined;
        if (method === undefined) continue;
        handled.add(handler);
        const guards = [...names(reflect.getMetadata('__guards__', controller)), ...names(reflect.getMetadata('__guards__', fn))];
        for (const base of segments(reflect.getMetadata('path', controller)))
          for (const path of segments(reflect.getMetadata('path', fn)))
            routes.push({ method: METHODS[method]!, local: join(base, path), controller: controller.name, handler, guards });
      }
    }
  }
  return routes;
}

/**
 * The inventory of Nest handlers matched to the Fastify table. `unmatched` is a handler Fastify does not serve;
 * `undeclared` is a served route no controller declares (only Swagger is expected there).
 */
export function inventoryOf({ registered, modules }: Pick<Awaited<ReturnType<typeof startedApi>>, 'registered' | 'modules'>) {
  const table = new Set(registered.map(route => route.method + ' ' + (route.path.replace(/\/+$/, '') || '/')));
  const claimed = new Set<string>();
  const unmatched: string[] = [];
  const routes: InventoryRoute[] = [];
  for (const { local, ...route } of declaredRoutes(modules)) {
    const found = [local, join('api/v1', local)].filter(path => table.has(route.method + ' ' + path));
    if (found.length !== 1) { unmatched.push(route.method + ' ' + local + ' ' + route.controller + '.' + route.handler); continue; }
    claimed.add(route.method + ' ' + found[0]);
    // Fastify answers HEAD for every GET with the same handler.
    if (route.method === 'GET') claimed.add('HEAD ' + found[0]);
    routes.push({ method: route.method, path: found[0]!, controller: route.controller, handler: route.handler, guards: route.guards });
  }
  const undeclared = [...table].filter(entry => !claimed.has(entry) && !entry.startsWith('OPTIONS ')).sort();
  routes.sort((a, b) => a.path.localeCompare(b.path, 'en') || a.method.localeCompare(b.method, 'en'));
  return { routes, unmatched, undeclared };
}

export async function routeInventory() {
  const started = await startedApi();
  try { return inventoryOf(started); } finally { await started.app.close(); }
}
