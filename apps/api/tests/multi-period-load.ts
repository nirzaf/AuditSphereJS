import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

type Review = { revision: string; fileSha256: string };
type Upload = (action: string, file: string, review?: Review) => Promise<Response>;

// One CSV across five distinct annual periods. Never repartition a single period to fit a limit.
export async function exerciseMultiPeriodLoad(firmId: string, clientId: string, engagementId: string, upload: Upload) {
  const { db, fixtureUser, validatePendingPeriods } = await import('@auditsphere/server');
  const years = ['2041', '2042', '2043', '2044', '2045'];
  const size = process.env['RUN_LARGE_PERIOD_INTAKE'] === '1' ? 20_000 : 10;
  const lines = ['PeriodCode,Entity,AccountCode,AccountName,NetClosingBalance,Currency,MappingCode'];
  for (const year of years) {
    await db.clientReportingPeriod.create({ data: { firmId, clientId, periodCode: year,
      startDate: new Date(year + '-01-01'), endDate: new Date(year + '-12-31'), currency: 'QAR',
      basis: 'Accrual', status: 'DRAFT', createdByUserId: fixtureUser, createdAt: new Date() } });
    for (let i = 0; i < size; i++) {
      const code = String(i + 1).padStart(8, '0');
      lines.push(`${year},HQ,${code},Synthetic,${i % 2 ? '-' : ''}${year}.000001,QAR,`);
    }
  }
  const file = lines.join('\n') + '\n';
  const fileSha256 = createHash('sha256').update(file).digest('hex');
  const request = async (action: string, review?: Review) => {
    const response = await upload(action, file, review);
    assert.equal(response.status, 200, await response.clone().text());
    const { value } = await response.json();
    assert.equal(value.fileSha256, fileSha256);
    assert.equal(value.canImport, true);
    assert.equal(value.periods.length, years.length);
    return value;
  };
  // Bad precision in the very last row must refuse the entire file before any earlier period seals.
  const invalid = file.replace(/000001,QAR,\n$/, '0000011,QAR,\n');
  const before = await db.periodDataset.count({ where: { engagementId } });
  const refused = await upload('preview', invalid);
  assert.equal(refused.status, 200);
  const { value } = await refused.json();
  assert.equal(value.canImport, false);
  assert.equal(value.periods.at(-1).periodCode, '2045');
  assert.match(value.periods.at(-1).error, new RegExp('^Row ' + size + ': amount exceeds 6 decimal places'));
  const rejected = await upload('import', invalid, value);
  assert.equal(rejected.status, 400);
  assert.equal((await rejected.json()).code, 'import.rejected');
  assert.equal(await db.periodDataset.count({ where: { engagementId } }), before);

  const start = performance.now();
  const preview = await request('preview');
  for (const [i, period] of preview.periods.entries()) {
    assert.equal(period.periodCode, years[i]);
    assert.equal(period.datasetId, null);
    assert.equal(period.rowCount, size);
    assert.equal(period.netTotal, '0.000000');
  }
  const reviewed = performance.now();
  const imported = await request('import', preview);
  const sealed = performance.now();
  assert.equal(await validatePendingPeriods(), years.length);
  const validated = performance.now();
  const replay = await request('import', preview);
  const retried = performance.now();
  assert.equal(await validatePendingPeriods(), 0);
  const scope = { firmId, clientId, engagementId, sourceFileSha256: fileSha256 };
  assert.equal(await db.periodDataset.count({ where: scope }), years.length);
  for (const [i, year] of years.entries()) {
    const period = replay.periods[i];
    assert.equal(period.periodCode, year);
    assert.equal(period.importState, 'SEALED');
    assert.equal(period.validationStatus, 'Accepted');
    assert.equal(period.datasetId, imported.periods[i].datasetId);
    assert.equal(period.operationId, imported.periods[i].operationId);
    const source = await db.periodDataset.findFirstOrThrow({ where: { ...scope, id: period.datasetId, periodId: preview.periods[i].periodId },
      select: { canonicalCsv: true, rawFileSha256Hex: true } });
    assert.equal(createHash('sha256').update(source.canonicalCsv).digest('hex'), source.rawFileSha256Hex);
    // A zero net alone cannot detect dropped balanced pairs or a swap between years.
    const totals = await db.$queryRaw<{ rows: number; net: string; mismatches: number }[]>`
      SELECT count(*)::int AS rows, sum(amount)::text AS net,
        count(*) FILTER (WHERE "sourceLine" NOT BETWEEN 2 AND ${size + 1}
          OR "accountCode" <> lpad(("sourceLine" - 1)::text, 8, '0')
          OR currency <> 'QAR' OR entity <> 'HQ'
          OR amount <> CASE WHEN "sourceLine" % 2 = 0 THEN 1 ELSE -1 END * ${year + '.000001'}::numeric)::int AS mismatches
      FROM "PeriodDatasetRow" WHERE "datasetId" = ${period.datasetId}::uuid`;
    assert.deepEqual(totals, [{ rows: size, net: '0.000000', mismatches: 0 }]);
    assert.equal(await db.auditEvent.count({ where: { engagementId, resourceId: period.datasetId, action: 'PERIOD_DATASET_SEALED' } }), 1);
    assert.equal(await db.periodSourceDecision.count({ where: { periodId: period.periodId } }), 0);
  }
  console.log('AC-48 multi-period TB', JSON.stringify({ rows: size * years.length, bytes: Buffer.byteLength(file),
    previewMs: Math.ceil(reviewed - start), importMs: Math.ceil(sealed - reviewed), validationMs: Math.ceil(validated - sealed),
    totalMs: Math.ceil(validated - start), retryMs: Math.ceil(retried - validated) }));
}
