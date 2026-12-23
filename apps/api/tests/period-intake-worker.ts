// Only the disposable period-intake fixture starts this worker, with its separately provisioned database role.
const url = new URL(process.env.DATABASE_URL ?? '');
if (!process.send || process.env.NODE_ENV !== 'test' || process.env.SERVICE_NAME !== 'auditsphere-worker' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username !== 'auditsphere_worker' ||
    process.env.WORKER_DATABASE_URL !== process.env.DATABASE_URL || process.env.MIGRATION_DATABASE_URL)
  throw new Error('Expected isolated intake worker');

const { db, Readiness, operationalMetrics, calculatePendingPackages, StatementRenderService, renderStatementDraftPdf } = await import('@auditsphere/server');
// Run the production role check on the existing disposable worker pool.
process.env.NODE_ENV = 'production';
try {
  await new Readiness(db, operationalMetrics, { ping: async () => true, close() {} }).assertRequired();
} finally {
  process.env.NODE_ENV = 'test';
}
process.on('message', async command => {
  if (command === 'close') {
    await db.$disconnect();
    process.disconnect();
    return;
  }
  if (command !== 'render' && command !== 'packages') throw new Error('Unexpected intake command');
  const result = command === 'render' ? await new StatementRenderService(db, renderStatementDraftPdf).renderNext() : await calculatePendingPackages();
  process.send!(command === 'render' ? Boolean(result) : result);
});
