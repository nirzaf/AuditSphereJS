import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { VALIDATE_PERIOD } from './period-ui.js';

type Claim = { id: string; datasetId: string; currency: string; rowCount: number; engagementId: string; revision: bigint };

/** Local validation has no provider effects. A rollback releases the row lock with the operation still queued. */
async function validateOne() {
  return db.$transaction(async tx => {
    const [claim] = await tx.$queryRaw<Claim[]>`
      SELECT o.id, d.id AS "datasetId", d.currency, d."rowCount", d."engagementId", d.revision
      FROM background_operations o JOIN "PeriodDataset" d
        ON (d."operationId",d."firmId",d."clientId",d."engagementId") = (o.id,o."firmId",o."clientId",o."engagementId")
      WHERE o.type = ${VALIDATE_PERIOD} AND o.state = 'QUEUED' AND d."importState" = 'SEALED' AND d.revision = 1
      ORDER BY o."startedAt", o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`;
    if (!claim) return false;
    const rows = await tx.periodDatasetRow.findMany({
      where: { datasetId: claim.datasetId }, orderBy: { sourceLine: 'asc' },
      select: { entity: true, accountCode: true, amount: true, currency: true, sourceLine: true },
    });
    const issues: { row: number | null; code: string }[] = [];
    const keys = new Set<string>();
    if (rows.length === 0 || rows.length !== claim.rowCount) issues.push({ row: null, code: 'ROW_COUNT_MISMATCH' });
    let total = Decimal6.zero();
    for (const row of rows) {
      const key = JSON.stringify([row.entity, row.accountCode]);
      if (!row.accountCode.trim()) issues.push({ row: row.sourceLine, code: 'MISSING_ACCOUNT_CODE' });
      if (row.currency !== claim.currency) issues.push({ row: row.sourceLine, code: 'CURRENCY_MISMATCH' });
      if (keys.has(key)) issues.push({ row: row.sourceLine, code: 'DUPLICATE_AMBIGUOUS_KEY' });
      keys.add(key);
      total = total.add(Decimal6.from(row.amount.toFixed(6)));
    }
    if (total.minor !== 0n) issues.push({ row: null, code: 'UNBALANCED' });
    const evidence = { datasetId: claim.datasetId, revision: claim.revision.toString(), controlTotal: total.toFixed(),
      balanced: rows.length > 0 && total.minor === 0n, validationStatus: issues.length ? 'Rejected' : 'Accepted', issues };
    const digest = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
    await tx.backgroundOperation.update({ where: { id: claim.id }, data: {
      state: 'COMPLETED', result: { ...evidence, digest }, attemptCount: { increment: 1 }, completedAt: new Date(), progressRows: rows.length,
    } });
    return true;
  }, { timeout: 30000 });
}

export async function validatePendingPeriods() {
  let count = 0;
  while (count < 25 && await validateOne()) count++;
  return count;
}
