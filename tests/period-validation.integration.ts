import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
const firmId = 'ad130000-0000-4000-8000-000000000001';
const clientId = 'ad130000-0000-4000-8000-000000000002';
const engagementId = 'ad130000-0000-4000-8000-000000000003';
const importerId = 'ad130000-0000-4000-8000-000000000004';
const hex = () => randomBytes(32).toString('hex');

type Row = { entity?: string; accountCode: string; amount: string; currency?: string };

test('[AC-13] wrong-currency, closed-period, unbalanced, multi-entity and incomplete trial balances never become sealed sources, and accepted sources keep their file lines', { timeout: 240_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_period_validation').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  try {
    const uri = container.getConnectionUri();
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri }, timeout: 45_000, stdio: 'pipe' });
    Object.assign(process.env, { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri });
    const { db, validatePendingPeriods } = await import('@auditsphere/server');
    try {
      await db.firm.create({ data: { id: firmId, name: 'Validation firm' } });
      await db.client.create({ data: { id: clientId, firmId, name: 'Qatar Fabrics' } });
      await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'FY2026 audit', state: 'FIELDWORK_EXECUTION' } });
      await db.user.create({ data: { id: importerId, email: 'importer@example.test', role: 'PREPARER' } });
      const period = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: '2026', startDate: new Date('2026-01-01'),
        endDate: new Date('2026-12-31'), currency: 'QAR', basis: 'ACCRUAL', status: 'ACTIVE', createdByUserId: importerId, createdAt: new Date() } });
      const scope = { firmId, clientId, engagementId };

      const usd = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: '2026-USD', startDate: new Date('2026-01-01'),
        endDate: new Date('2026-12-31'), currency: 'USD', basis: 'ACCRUAL', status: 'ACTIVE', createdByUserId: importerId, createdAt: new Date() } });
      const closed = await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: '2025', startDate: new Date('2025-01-01'),
        endDate: new Date('2025-12-31'), currency: 'QAR', basis: 'ACCRUAL', status: 'CLOSED', createdByUserId: importerId, createdAt: new Date() } });

      // Mirrors importPeriod: one transaction creates the queued validation, loads the rows with their file lines and seals.
      let serial = 0;
      const seal = (rows: Row[], options: { currency?: string; rowCount?: number; periodId?: string; seal?: boolean } = {}) => db.$transaction(async tx => {
        const id = randomUUID(), operationId = randomUUID();
        const canonicalCsv = 'Entity,AccountCode,AccountName,NetClosingBalance,Currency\n' + rows.map(r => [r.entity ?? 'A', r.accountCode, 'Account', r.amount, r.currency ?? 'QAR'].join(',')).join('\n') + '\n#' + serial++;
        await tx.backgroundOperation.create({ data: { ...scope, id: operationId, type: 'ValidateTrialBalance.v1' } });
        await tx.periodDataset.create({ data: {
          ...scope, id, operationId, periodId: options.periodId ?? period.id, periodRevision: hex(), reviewRevision: hex(), importProfileVersion: 'tb-signed-net.v1',
          sourceLayout: 'SIGNED_NET', digestVersion: 'tb-csv-normalized.v3', sourceFileSha256: hex(), rawFileSha256Hex: createHash('sha256').update(canonicalCsv).digest('hex'),
          normalizedDatasetDigest: hex(), canonicalCsv, formulaEvidence: [], rowCount: options.rowCount ?? rows.length, currency: options.currency ?? 'QAR',
          importedAt: new Date(), importedByUserId: importerId,
        } });
        if (rows.length) await tx.periodDatasetRow.createMany({ data: rows.map((row, index) => ({
          datasetId: id, sourceLine: index + 2, entity: row.entity ?? 'A', accountCode: row.accountCode, accountName: 'Account ' + row.accountCode,
          amount: row.amount, currency: row.currency ?? 'QAR',
        })) });
        if (options.seal !== false) await tx.periodDataset.update({ where: { id }, data: { importState: 'SEALED' } });
        return { id, operationId };
      });
      const balanced: Row[] = [{ accountCode: '1000', amount: '125000.500000' }, { accountCode: '3000', amount: '-125000.500000' }];

      // The database refuses every invalid source before it can become reporting data, and nothing partial is left behind.
      const refused = async (attempt: Promise<unknown>, message: RegExp) => assert.rejects(attempt, (e: unknown) => message.test(String((e as Error).message) + JSON.stringify(e)));
      await refused(seal([{ accountCode: '1000', amount: '125000.500000' }, { accountCode: '3000', amount: '-125000.490000' }]), /complete balanced source/);
      await refused(seal(balanced, { currency: 'USD' }), /Invalid period dataset context/);
      await refused(seal(balanced.map(r => ({ ...r, currency: 'USD' })), { periodId: usd.id }), /Invalid period dataset context/);
      await refused(seal([balanced[0]!, { ...balanced[1]!, currency: 'USD' }]), /sealed or incompatible with row/);
      await refused(seal(balanced, { periodId: closed.id }), /Invalid period dataset context/);
      await refused(seal([balanced[0]!, { ...balanced[1]!, entity: 'B' }]), /complete balanced source/);
      await refused(seal(balanced, { rowCount: 3 }), /complete balanced source/);
      await refused(seal([], { rowCount: 0 }), /rowCount_check|check constraint/);
      await refused(seal(balanced, { seal: false }), /Cannot commit an unfinished dataset/);
      assert.equal(await db.periodDataset.count(), 0);
      assert.equal(await db.periodDatasetRow.count(), 0);
      assert.equal(await db.backgroundOperation.count(), 0);

      const accepted = await seal(balanced);
      await refused(seal([{ accountCode: '1000', amount: '50.000000' }, { accountCode: '1000', amount: '-50.000000' }]), /PeriodDatasetRow_datasetId_entity_accountCode_key|Unique constraint/);
      const second = await seal([{ accountCode: '1000', amount: '50.000000' }, { accountCode: '2000', amount: '-75.000000' }, { accountCode: '3000', amount: '25.000000' }]);
      await refused(db.periodDataset.update({ where: { id: accepted.id }, data: { importState: 'SEALED' } }), /seal exactly once/);
      await refused(db.$executeRaw`UPDATE "PeriodDatasetRow" SET amount = 0 WHERE "datasetId" = ${accepted.id}::uuid`, /./);
      await refused(db.periodDatasetRow.create({ data: { datasetId: accepted.id, sourceLine: 3, entity: 'A', accountCode: '9000', accountName: 'Late', amount: '0', currency: 'QAR' } }), /sealed or incompatible with row/);

      const rowsBefore = await db.periodDatasetRow.findMany({ orderBy: [{ datasetId: 'asc' }, { sourceLine: 'asc' }] });
      // Two workers race; each sealed source is validated exactly once.
      const counts = await Promise.all([validatePendingPeriods(), validatePendingPeriods()]);
      assert.equal(counts[0] + counts[1], 2);
      assert.equal(await validatePendingPeriods(), 0);

      type Result = { datasetId: string; revision: string; controlTotal: string; balanced: boolean; validationStatus: string; digest: string;
        issues: { rowKey: string; severity: string; code: string; message: string }[] };
      const result = async (source: { id: string; operationId: string }) => {
        const operation = await db.backgroundOperation.findUniqueOrThrow({ where: { id: source.operationId } });
        assert.deepEqual([operation.state, operation.attemptCount], ['COMPLETED', 1]);
        const value = operation.result as unknown as Result;
        assert.equal(value.datasetId, source.id);
        // The digest covers the evidence in the worker's own key order; jsonb storage reorders keys.
        const evidence = { datasetId: value.datasetId, revision: value.revision, controlTotal: value.controlTotal, balanced: value.balanced,
          validationStatus: value.validationStatus, issues: value.issues };
        assert.equal(value.digest, createHash('sha256').update(JSON.stringify(evidence)).digest('hex'), 'the result digest covers the stored evidence');
        return value;
      };
      const ok = await result(accepted);
      assert.deepEqual([ok.validationStatus, ok.balanced, ok.controlTotal, ok.issues.length], ['Accepted', true, '0.000000', 0]);
      const other = await result(second);
      assert.deepEqual([other.validationStatus, other.balanced, other.controlTotal, other.issues.length], ['Accepted', true, '0.000000', 0]);
      assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'PERIOD_DATASET_VALIDATED' } }), 2);

      // Validation never rewrites the source: every row keeps its original file line, amount and currency.
      assert.deepEqual(await db.periodDatasetRow.findMany({ orderBy: [{ datasetId: 'asc' }, { sourceLine: 'asc' }] }), rowsBefore);
      const lines = await db.periodDatasetRow.findMany({ where: { datasetId: second.id }, orderBy: { sourceLine: 'asc' }, select: { sourceLine: true, accountCode: true } });
      assert.deepEqual(lines, [{ sourceLine: 2, accountCode: '1000' }, { sourceLine: 3, accountCode: '2000' }, { sourceLine: 4, accountCode: '3000' }]);
      console.log('AC-13 period sources: 10 invalid sources refused by the database, 2 valid sources accepted once each');
    } finally {
      await db.$disconnect();
    }
  } finally {
    await container.stop();
  }
});
