import { describe, expect, it } from 'bun:test';
import type { Database } from '../src/platform/data.module.js';

process.env['DATABASE_URL'] ??= 'postgresql://test:test@127.0.0.1:5432/auditsphere';
const { FixedClock } = await import('../src/platform/clock.js');
const { StatementRenderService } = await import('../src/modules/reporting/statement-render-worker.js');
const { UploadSweepService } = await import('../src/modules/fieldwork/uploads.js');

const id = '00000000-0000-4000-8000-000000000001';
const hash = 'a'.repeat(64);
const identity = { packageId: id, layoutId: id, periodId: id, bookId: null, snapshotHash: hash, layoutHash: hash, sourceHash: hash,
  packageCalculationHash: hash, basis: 'IFRS', periodStart: '2026-01-01', taxonomyVersion: '1', templateVersion: '1',
  calculationEngineVersion: '1', rendererVersion: 'auditspherejs.statement-pdf.v1' };

/** One queued PDF statement, and every state the service writes back. */
function statementQueue() {
  const written: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => sql.join('').includes('FROM "StatementRender"')
      ? [{ id, format: 'pdf', identity }] : [{ snapshot: new Uint8Array([1]) }],
    statementRender: { updateMany: async ({ data }: { data: Record<string, unknown> }) => { written.push(data); return { count: 1 }; } },
  };
  const database = { $transaction: async (work: (client: typeof tx) => unknown) => work(tx) } as unknown as Database;
  return { database, written };
}

describe('services take their dependencies as constructor arguments', () => {
  it('records a rendered statement, and a renderer failure, without a browser', async () => {
    const done = statementQueue();
    const renderer = async () => ({ bytes: Buffer.from('pdf'), sha256: hash, pageCount: 2, provenance: { renderer: 'stand-in' } });
    expect(await new StatementRenderService(done.database, renderer as never).renderNext()).toBe(true);
    expect(done.written).toHaveLength(1);
    expect(done.written[0]).toMatchObject({ state: 'COMPLETED', digest: hash, provenance: { renderer: 'stand-in', pageCount: 2 } });

    const failed = statementQueue();
    const broken = async () => { throw new Error('renderer unavailable'); };
    expect(await new StatementRenderService(failed.database, broken as never).renderNext()).toBe(true);
    expect(failed.written).toEqual([{ state: 'FAILED' }]);
  });

  it('sweeps uploads by the injected clock and store', async () => {
    const now = new Date('2026-03-01T12:00:00Z');
    const removed: unknown[][] = [];
    const writes: Array<Record<string, unknown>> = [];
    let expiryCutoff: unknown;
    const candidate = { id, key: 'engagement/object', reference: null, sha256: hash, status: 'PENDING', cleanupStartedAt: null,
      engagement: { id, firmId: id, clientId: id } };
    const database = {
      documentUploadSession: { updateMany: async ({ where }: { where: { expiresAt: unknown } }) => { expiryCutoff = where.expiresAt; return { count: 0 }; } },
      storedObject: {
        findMany: async () => [candidate],
        updateMany: async ({ data }: { data: Record<string, unknown> }) => { writes.push(data); return { count: 1 }; },
      },
    } as unknown as Database;
    const storage = { provider: () => 'local-s3', storeFile: async () => 'unused', removeObject: async (...args: unknown[]) => { removed.push(args); } };

    const outcome = await new UploadSweepService(database, new FixedClock(now), storage as never).sweep({ olderThanMinutes: 60 });
    expect(expiryCutoff).toEqual({ lt: now });
    expect(removed).toEqual([['engagement/object', undefined, hash]]);
    expect(writes).toEqual([{ status: 'CLEANING', cleanupStartedAt: now }, { status: 'CLEANED', cleanupStartedAt: null, resolvedAt: now }]);
    expect(outcome).toMatchObject({ scanned: 1, cleaned: 1, reviewRequired: 0 });
  });
});
