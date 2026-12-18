import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'ac140000-0000-4000-8000-000000000001';
const clientId = 'ac140000-0000-4000-8000-000000000002';
const engagementId = 'ac140000-0000-4000-8000-000000000003';
const importerId = 'ac140000-0000-4000-8000-000000000004';
const reviewerId = 'ac140000-0000-4000-8000-000000000005';
const hex = () => randomBytes(32).toString('hex');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

type Row = { accountCode: string; amount: string };
type File = { canonicalCsv: string; normalizedDatasetDigest: string; rows: Row[] };

test('[AC-14] repeating the same trial balance file or crashing before acceptance never duplicates the population, and the accepted source changes only by one atomic acceptance', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_period_acceptance').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri });
    const { db, validatePendingPeriods } = await import('@auditsphere/server');
    try {
      await db.firm.create({ data: { id: firmId, name: 'Acceptance firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Qatar Fabrics' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'FY2026 audit', state: 'FIELDWORK_EXECUTION' } });
      await db.user.createMany({ data: [
        { id: importerId, email: 'importer@example.test', role: 'PREPARER' },
        { id: reviewerId, email: 'reviewer@example.test', role: 'REVIEWER' },
      ] });
      const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: '2026', startDate: new Date('2026-01-01'),
        endDate: new Date('2026-12-31'), currency: 'QAR', basis: 'ACCRUAL', status: 'ACTIVE', createdByUserId: importerId, createdAt: new Date() } });
      const scope = { firmId, clientId, engagementId };

      const file = (rows: Row[], label: string): File => {
        const canonicalCsv = 'Entity,AccountCode,AccountName,NetClosingBalance,Currency\n' + rows.map(r => ['A', r.accountCode, 'Account', r.amount, 'QAR'].join(',')).join('\n') + '\n#' + label;
        return { canonicalCsv, normalizedDatasetDigest: sha('normalized:' + label), rows };
      };
      // Mirrors importPeriod: one transaction creates the queued validation, loads every row with its file line and seals.
      const load = (source: File, options: { crash?: boolean } = {}) => db.$transaction(async tx => {
        const id = randomUUID(), operationId = randomUUID();
        await tx.backgroundOperation.create({ data: { ...scope, id: operationId, type: 'ValidateTrialBalance.v1' } });
        await tx.periodDataset.create({ data: {
          ...scope, id, operationId, periodId: period.id, periodRevision: hex(), reviewRevision: hex(), importProfileVersion: 'tb-signed-net.v1',
          sourceLayout: 'SIGNED_NET', digestVersion: 'tb-csv-normalized.v3', sourceFileSha256: hex(), rawFileSha256Hex: sha(source.canonicalCsv),
          normalizedDatasetDigest: source.normalizedDatasetDigest, canonicalCsv: source.canonicalCsv, formulaEvidence: [], rowCount: source.rows.length,
          currency: 'QAR', importedAt: new Date(), importedByUserId: importerId,
        } });
        await tx.periodDatasetRow.createMany({ data: source.rows.map((row, index) => ({
          datasetId: id, sourceLine: index + 2, entity: 'A', accountCode: row.accountCode, accountName: 'Account ' + row.accountCode, amount: row.amount, currency: 'QAR',
        })) });
        if (options.crash) throw new Error('import worker stopped before sealing');
        await tx.periodDataset.update({ where: { id }, data: { importState: 'SEALED' } });
        return { id, operationId, normalizedDatasetDigest: source.normalizedDatasetDigest };
      });
      const refused = async (attempt: Promise<unknown>, message: RegExp) =>
        assert.rejects(attempt, (e: unknown) => message.test(String((e as Error).message) + JSON.stringify(e)));
      const population = async () => ({ datasets: await db.periodDataset.count(), rows: await db.periodDatasetRow.count(), operations: await db.backgroundOperation.count() });

      // The accepted source in a period is the latest acceptance receipt, never a pointer on the rows.
      const current = async () => (await db.periodSourceDecision.findFirst({
        where: { ...scope, periodId: period.id, currency: 'QAR', entity: 'A' }, orderBy: { generation: 'desc' }, select: { datasetId: true, generation: true } }));
      let generation = 0n;
      const accept = (source: { id: string; normalizedDatasetDigest: string }, options: { by?: string; generation?: bigint } = {}) =>
        db.periodSourceDecision.create({ data: {
          ...scope, id: randomUUID(), datasetId: source.id, periodId: period.id, currency: 'QAR', entity: 'A', sourceIdentityHash: source.normalizedDatasetDigest,
          reviewRevision: hex(), evidenceReference: 'Reviewer compared the signed trial balance with the client ledger.', acceptedByUserId: options.by ?? reviewerId,
          generation: options.generation ?? generation + 1n, createdAt: new Date(),
        } });

      const january = file([{ accountCode: '1000', amount: '125000.500000' }, { accountCode: '3000', amount: '-125000.500000' }], 'january');
      const first = await load(january);
      assert.equal(await validatePendingPeriods(), 1);
      await accept(first); generation = 1n;
      assert.deepEqual(await current(), { datasetId: first.id, generation: 1n });
      const afterFirst = await population();
      assert.deepEqual(afterFirst, { datasets: 1, rows: 2, operations: 1 });

      // Repeating the same file, or the same content in a re-encoded file, adds nothing.
      await refused(load(january), /period_dataset_source_key|Unique constraint/);
      await refused(load({ ...file(january.rows, 'january re-exported'), normalizedDatasetDigest: january.normalizedDatasetDigest }), /period_dataset_content_key|Unique constraint/);
      assert.deepEqual(await population(), afterFirst);

      // Two identical imports racing each other leave exactly one source.
      const february = file([{ accountCode: '1000', amount: '130000.000000' }, { accountCode: '2000', amount: '-4999.500000' }, { accountCode: '3000', amount: '-125000.500000' }], 'february');
      const race = await Promise.allSettled([load(february), load(february)]);
      assert.deepEqual(race.map(r => r.status).sort(), ['fulfilled', 'rejected']);
      const second = (race.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof load>>>).value;
      assert.deepEqual(await population(), { datasets: 2, rows: 5, operations: 2 });

      // A crash part way through loading leaves no rows, no source and no queued validation.
      await refused(load(file([{ accountCode: '1000', amount: '1.000000' }, { accountCode: '3000', amount: '-1.000000' }], 'march'), { crash: true }), /import worker stopped before sealing/);
      assert.deepEqual(await population(), { datasets: 2, rows: 5, operations: 2 });

      // A sealed replacement stays outside reporting until it is validated and independently accepted.
      assert.deepEqual(await current(), { datasetId: first.id, generation: 1n }, 'the prior source stays authoritative while the replacement awaits validation');
      await refused(accept(second), /Independent acceptance requires an open, validated and balanced source/);
      assert.equal(await validatePendingPeriods(), 1);
      assert.deepEqual(await current(), { datasetId: first.id, generation: 1n }, 'validation alone does not replace the accepted source');
      await refused(accept(second, { by: importerId }), /Independent acceptance requires an open, validated and balanced source/);
      await refused(accept(second, { generation: 1n }), /Stale accounting generation|period_source_decision_generation|Unique constraint/);
      await refused(accept(second, { generation: 3n }), /Stale accounting generation/);
      assert.deepEqual(await current(), { datasetId: first.id, generation: 1n });

      const replaced = await accept(second); generation = 2n;
      assert.deepEqual(await current(), { datasetId: second.id, generation: 2n });
      await refused(accept(second), /Unique constraint|datasetId/);
      await refused(db.periodSourceDecision.update({ where: { id: replaced.id }, data: { evidenceReference: 'Changed afterwards.' } }), /./);
      await refused(db.periodSourceDecision.delete({ where: { id: replaced.id } }), /./);

      // The earlier source and its rows are kept unchanged as history.
      const rows = await db.periodDatasetRow.findMany({ where: { datasetId: first.id }, orderBy: { sourceLine: 'asc' }, select: { sourceLine: true, accountCode: true, amount: true } });
      assert.deepEqual(rows.map(r => [r.sourceLine, r.accountCode, r.amount.toFixed(6)]), [[2, '1000', '125000.500000'], [3, '3000', '-125000.500000']]);
      assert.equal(await db.periodSourceDecision.count(), 2);
      console.log('AC-14 period sources: 3 repeat imports and 1 crash added nothing; the accepted source changed only by acceptance');
    } finally {
      await db.$disconnect();
    }
  } finally {
    await container.stop();
  }
});
