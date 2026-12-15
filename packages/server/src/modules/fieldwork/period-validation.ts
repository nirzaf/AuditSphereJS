import { createHash, randomUUID } from 'node:crypto';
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
    const issues: { id: string; rowKey: string; severity: 'ERROR'; code: string; message: string; createdAt: string }[] = [];
    function issue(code: string, message: string, rowKey = 'DATASET') {
      issues.push({ id: randomUUID(), rowKey: rowKey.trim().slice(0, 200), severity: 'ERROR', code, message, createdAt: new Date().toISOString() });
    }
    const keys = new Map<string, { entity: string; accountCode: string; count: number }>();
    if (!rows.length) issue('NO_ROWS', 'The dataset contains no trial-balance rows.');
    else if (rows.length !== claim.rowCount) issue('ROW_COUNT_MISMATCH', 'The source row count differs from its sealed count.');
    if (!claim.currency.trim()) issue('MISSING_CURRENCY', 'The dataset currency is missing.');
    let total = Decimal6.zero();
    for (const row of rows) {
      const key = JSON.stringify([row.entity, row.accountCode]);
      if (!row.accountCode.trim()) issue('MISSING_ACCOUNT_CODE', 'A row has no account code.', row.accountCode);
      if (row.currency !== claim.currency)
        issue('CURRENCY_MISMATCH', `Row currency ${row.currency} does not match the dataset currency ${claim.currency}.`, row.accountCode);
      const existing = keys.get(key);
      if (existing) existing.count++;
      else keys.set(key, { entity: row.entity, accountCode: row.accountCode, count: 1 });
      total = total.add(Decimal6.from(row.amount.toFixed(6)));
    }
    for (const { entity, accountCode, count } of keys.values()) {
      if (count > 1) issue('DUPLICATE_AMBIGUOUS_KEY', `Entity/account key '${entity}/${accountCode}' appears ${count} times.`, accountCode);
    }
    if (total.minor !== 0n) issue('UNBALANCED', `Signed total ${total.toFixed()} is not zero.`);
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
