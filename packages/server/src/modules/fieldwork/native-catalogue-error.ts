import { UiError } from '../../platform/ui-errors.js';

type PgFailure = { code?: unknown; meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } } };
const states = {
  P0002: [404, 'not.found'],
  '42501': [403, 'scope.denied'],
  '22023': [400, 'request.invalid'],
  '22P02': [400, 'request.invalid'],
  '23514': [409, 'gate.blocked'],
  '40001': [409, 'revision.stale'],
  '23505': [409, 'idempotency.conflict'],
} as const;

const isSqlState = (value: unknown): value is string => typeof value === 'string' && /^[0-9A-Z]{5}$/.test(value);

export function nativeCatalogueSqlState(error: unknown): string | null {
  const e = error as PgFailure | null | undefined;
  const driver = e?.meta?.driverAdapterError?.cause?.originalCode;
  const state = isSqlState(driver) ? driver : isSqlState(e?.meta?.code) ? e.meta.code : null;
  return e?.code === 'P2010' ? state : null;
}

export function raiseNativeCatalogueError(error: unknown): never {
  const state = nativeCatalogueSqlState(error);
  if (state !== null && Object.hasOwn(states, state)) {
    const [status, publicCode] = states[state as keyof typeof states];
    throw new UiError(status, publicCode);
  }
  // The controller's UiErrorFilter preserves unexpected-outcome semantics without logging raw PG details.
  throw error;
}
