import { beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { accessOf, UNGUARDED } from './route-access.js';
import { routeInventory } from './route-inventory.js';

/** One line per route. Refresh deliberately with UPDATE_ROUTE_BASELINE=1 and review the diff. */
const baseline = new URL('./route-baseline.txt', import.meta.url);

describe('API route inventory', () => {
  let inventory: Awaited<ReturnType<typeof routeInventory>>;
  beforeAll(async () => { inventory = await routeInventory(); }, 60_000);

  it('matches every handler to one served route', () => {
    expect(inventory.unmatched).toEqual([]);
    expect(inventory.undeclared.filter(entry => !/^(GET|HEAD) \/api\/docs([/-]|$)/.test(entry))).toEqual([]);
  });

  it('keeps every method, path, handler and access class of the reviewed baseline', () => {
    const lines = inventory.routes.map(route =>
      [route.method, route.path, route.controller + '.' + route.handler, accessOf(route)].join(' '));
    if (process.env['UPDATE_ROUTE_BASELINE']) writeFileSync(baseline, lines.join('\n') + '\n');
    expect(lines).toEqual(readFileSync(baseline, 'utf8').trimEnd().split('\n'));
  });

  it('has no unused entry in the reviewed list of unguarded handlers', () => {
    const used = new Set(inventory.routes.filter(route => !route.guards.length).flatMap(route => {
      const exact = route.controller + '.' + route.handler;
      return [UNGUARDED[exact] ? exact : route.controller];
    }));
    expect(Object.keys(UNGUARDED).filter(key => !used.has(key))).toEqual([]);
  });
});
