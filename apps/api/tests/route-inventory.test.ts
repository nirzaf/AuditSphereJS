import { beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PUBLIC_HANDLERS, SELF_CHECKED_HANDLERS } from './route-access.js';
import { routeInventory, type InventoryRoute } from './route-inventory.js';

/** One line per route. Refresh deliberately with UPDATE_ROUTE_BASELINE=1 and review the diff. */
const baseline = new URL('./route-baseline.txt', import.meta.url);
const handlers = (routes: InventoryRoute[]) => [...new Set(routes.map(route => route.controller + '.' + route.handler))].sort();

describe('API route inventory', () => {
  let inventory: Awaited<ReturnType<typeof routeInventory>>;
  beforeAll(async () => { inventory = await routeInventory(); }, 60_000);

  it('matches every handler to one served route', () => {
    expect(inventory.unmatched).toEqual([]);
    expect(inventory.undeclared.filter(entry => !/^(GET|HEAD) \/api\/docs([/-]|$)/.test(entry))).toEqual([]);
  });

  it('resolves every route to one access policy that agrees with its guard', () => {
    expect(handlers(inventory.routes.filter(route => !route.access))).toEqual([]);
    // An explicit policy may widen nothing a declared guard still enforces.
    const conflicting = inventory.routes.filter(route => route.guardAccess.length > 1
      || route.guardAccess.some(access => access !== route.access));
    expect(handlers(conflicting)).toEqual([]);
  });

  it('keeps every method, path, handler and access class of the reviewed baseline', () => {
    const lines = inventory.routes.map(route =>
      [route.method, route.path, route.controller + '.' + route.handler, route.access].join(' '));
    if (process.env['UPDATE_ROUTE_BASELINE']) writeFileSync(baseline, lines.join('\n') + '\n');
    expect(lines).toEqual(readFileSync(baseline, 'utf8').trimEnd().split('\n'));
  });

  it('opens exactly the reviewed public handlers, each with a reason', () => {
    const open = inventory.routes.filter(route => route.access === 'public');
    expect(handlers(open)).toEqual(PUBLIC_HANDLERS);
    expect(open.filter(route => !route.reason)).toEqual([]);
  });

  it('leaves exactly the reviewed handlers to check access themselves', () => {
    expect(handlers(inventory.routes.filter(route => route.access !== 'public' && route.reason))).toEqual(SELF_CHECKED_HANDLERS);
  });
});
