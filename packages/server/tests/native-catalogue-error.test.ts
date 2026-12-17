import { describe, expect, test } from 'bun:test';
import type { ArgumentsHost } from '@nestjs/common';
import { raiseNativeCatalogueError } from '../src/modules/fieldwork/native-catalogue-error.js';
import { UiErrorFilter } from '../src/platform/ui-errors.js';

const raw = 'raw SQL and tenant details must not be on the wire';
function render(error: unknown, method = 'POST') {
  let status = 0;
  let response: unknown;
  const logs: unknown[] = [];
  const host = { switchToHttp: () => ({
    getRequest: () => ({ method, id: 'synthetic-correlation', log: { error: (fields: unknown) => logs.push(fields) } }),
    getResponse: () => ({ header() {}, status: (n: number) => ({ send: (value: unknown) => { status = n; response = value; } }) }),
  }) } as unknown as ArgumentsHost;
  try {
    raiseNativeCatalogueError(error);
  } catch (translated) {
    new UiErrorFilter().catch(translated, host);
  }
  expect(JSON.stringify({response, logs})).not.toContain(raw);
  return { status, response };
}
describe('native catalogue SQLSTATE adaptation', () => {
  for (const [state, status, code] of [
    ['P0002', 404, 'not.found'], ['42501', 403, 'scope.denied'],
    ['22023', 400, 'request.invalid'], ['22P02', 400, 'request.invalid'],
    ['23514', 409, 'gate.blocked'], ['40001', 409, 'revision.stale'],
    ['23505', 409, 'idempotency.conflict'],
  ] as const) {
    test(state + ' produces the same sanitized refusal from both supported Prisma layouts', () => {
      const wire = { status, response: { code } };
      expect(render({ code: 'P2010', message: raw, meta: { code: state, message: raw } })).toEqual(wire);
      expect(render({ code: 'P2010', message: raw, meta: { driverAdapterError: { cause: { originalCode: state, originalMessage: raw } } } })).toEqual(wire);
    });
  }
  test('nested authoritative SQLSTATE wins and unknown SQLSTATE stays a sanitized uncertain outcome', () => {
    expect(render({ code: 'P2010', meta: { code: '23505', driverAdapterError: { cause: { originalCode: '42501' } } } }))
      .toEqual({ status: 403, response: { code: 'scope.denied' } });
    const unknown = { code: 'P2010', message: raw, meta: { code: '23505', driverAdapterError: { cause: { originalCode: 'XX000' } } } };
    expect(render(unknown).status).toBe(500);
    expect(render(unknown, 'GET').status).toBe(503);
    expect(render({ code: 'P9999', message: raw, meta: { code: '42501' } }).status).toBe(500);
  });
});
