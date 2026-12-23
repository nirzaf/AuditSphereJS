import { it, expect } from 'bun:test';
import { cycleViolations, databaseImporters, databaseImportViolations, importCycles, KNOWN_CYCLES, PLATFORM_EXCEPTIONS, platformViolations, violations } from '../scripts/check-boundaries.ts';
it('rejects browser persistence and private cross-module imports', () => {
  expect(violations("import { db } from '@auditsphere/server'", 'web')).toContain('browser imports server persistence');
  expect(violations("import { db } from '../../packages/server/src/platform/db.js'", 'web')).toContain('browser imports server persistence');
  expect(violations("import { invoice } from '../practice/service.js'", 'commercial')).toHaveLength(1);
  expect(violations("import { invoice } from '../practice/public.js'", 'commercial')).toHaveLength(0);
  expect(violations("import { invoice } from '../practice/public.js'; import { write } from '../practice/service.js'", 'commercial')).toHaveLength(1);
  expect(violations("import { states } from '@auditsphere/contracts'", 'web')).toHaveLength(0);
});

it('covers microsoft365 and every way of loading another module', () => {
  expect(violations("import { uuid } from '../microsoft365/tenant-administration.js'", 'practice')).toHaveLength(1);
  expect(violations("import { firmAdministrator } from '../practice/resource-planning.js'", 'microsoft365')).toHaveLength(1);
  expect(violations("import { verifiedArchiveResource } from '../microsoft365/public.js'", 'reporting')).toHaveLength(0);
  for (const source of [
    "export { x } from '../practice/service.js';",
    "export * from '../practice/service.js';",
    "import type { X } from '../practice/service.js';",
    "const x = await import('../practice/service.js');",
    "const x = await import(`../practice/service.js`);",
    "const x = require('../practice/service.js');",
    "import '../practice/service.js';",
    "import {\n  x,\n  y,\n} from '../../practice/service.js';",
  ]) expect(violations(source, 'microsoft365'), source).toHaveLength(1);
});

it('keeps platform free of domain modules apart from the listed exceptions', () => {
  expect(platformViolations("import { db } from './db.js'; import { x } from '../generated/prisma/client.js'", 'leases.ts')).toHaveLength(0);
  expect(platformViolations("import { x } from '../modules/practice/public.js'", 'leases.ts')).toHaveLength(1);
  expect(platformViolations("import { x } from '../../modules/practice/public.js'", 'realtime/gateway.ts')).toHaveLength(1);
  expect(platformViolations("await import('../modules/practice/ledger.js')", 'leases.ts')).toHaveLength(1);
  expect(platformViolations("import { commercialOnboardingCleared } from '../modules/commercial/public.js'", 'portal-auth.ts')).toHaveLength(0);
  expect(platformViolations("import { commercialOnboardingCleared, other } from '../modules/commercial/public.js'", 'portal-auth.ts')).toHaveLength(1);
  expect(platformViolations("import * as commercial from '../modules/commercial/public.js'", 'portal-auth.ts')).toHaveLength(1);
  expect(platformViolations("import { searchLibrary } from '../modules/practice/library.js'", 'ui-profile-controller.ts')).toHaveLength(1);
  expect(Object.keys(PLATFORM_EXCEPTIONS).sort()).toEqual(['portal-auth.ts', 'ui-profile-controller.ts']);
});

it('finds import cycles through a facade by the file that declares each symbol', () => {
  const files = new Map([
    ['modules/a/public.ts', "export { one } from './one.js'; export { two } from './two.js'; export type { Shape } from './three.js';"],
    ['modules/a/one.ts', "import { other } from '../b/public.js'; export const one = 1;"],
    ['modules/a/two.ts', 'export const two = 2;'],
    ['modules/a/three.ts', "import { other } from '../b/public.js'; export type Shape = object;"],
    ['modules/b/public.ts', "export { other } from './other.js';"],
    ['modules/b/other.ts', "import { two, type Shape } from '../a/public.js'; export const other = 3;"],
  ]);
  // b uses only `two`, so one -> other -> two is not a cycle.
  expect(importCycles(files)).toEqual([]);
  files.set('modules/a/two.ts', "import { other } from '../b/public.js'; export const two = 2;");
  expect(importCycles(files)).toEqual([['modules/a/two.ts', 'modules/b/other.ts']]);
  files.set('modules/b/other.ts', "import type { two } from '../a/public.js'; export const other = 3;");
  expect(importCycles(files)).toEqual([]);
});

it('lets a known import cycle shrink but not grow or gain a sibling', () => {
  const [known] = KNOWN_CYCLES;
  expect(cycleViolations([known!.slice(0, 2)])).toEqual([]);
  expect(cycleViolations([[...known!, 'modules/reporting/other.ts']])).toHaveLength(1);
  expect(cycleViolations([['modules/a/x.ts', 'modules/a/y.ts']])).toHaveLength(1);
});

it('lets the list of direct database imports shrink but never grow', () => {
  const importers = databaseImporters(new Map([
    ['platform/db.ts', 'export const db = 1;'],
    ['platform/a.ts', "import { db } from './db.js';"],
    ['platform/b.ts', "import type { db } from './db.js'; type X = typeof db;"],
    ['modules/x/c.ts', "import { type db } from '../../platform/db.js';"],
    ['modules/x/d.ts', "const { db } = await import('../../platform/db.js');"],
    ['modules/x/e.ts', "export { db } from '../../platform/db.js';"],
    ['modules/x/f.ts', "import { db } from './db.js';"],
  ]));
  expect(importers).toEqual(['modules/x/d.ts', 'modules/x/e.ts', 'platform/a.ts']);
  expect(databaseImportViolations(importers, importers)).toEqual([]);
  expect(databaseImportViolations(importers, importers.slice(1))[0]).toContain('imports the database client directly');
  expect(databaseImportViolations(importers, [...importers, 'platform/gone.ts'])[0]).toContain('remove it from');
});
