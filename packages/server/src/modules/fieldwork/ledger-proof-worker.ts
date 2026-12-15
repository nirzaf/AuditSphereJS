import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { uiDate } from '../../platform/ui-scope.js';
import { ledgerCompleteness } from './ledger-completeness.js';
import { canEditTrialBalance } from './trial-balance-state.js';

export const BUILD_PROOF = 'BuildGeneralLedgerCompleteness.v1';

// A worker crash before the transaction commits leaves a queued operation. The result and the
// service audit record commit together. Stale authority is terminal and requires investigation.
async function calculateOne() {
  return db.$transaction(async tx => {
    const [claim] = await tx.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM background_operations o JOIN "ClientLedgerProof" p ON p."operationId" = o.id
      WHERE o.type = ${BUILD_PROOF} AND o.state = 'QUEUED' ORDER BY o."startedAt", o.id
      LIMIT 1 FOR UPDATE OF o SKIP LOCKED`;
    if (!claim) return false;
    const proof = await tx.clientLedgerProof.findUniqueOrThrow({ where: { operationId: claim.id },
      include: { batch: { include: { period: true } } } });
    const { firmId, clientId, engagementId, batch, createdByUserId } = proof;
    const scope = { firmId, clientId, engagementId };
    const authorized = async () => {
      const engagement = await tx.engagement.findFirst({
        where: { firmId, clientId, id: engagementId, client: { status: { not: 'ARCHIVED' } } }, select: { state: true },
      });
      if (!engagement || !canEditTrialBalance(engagement.state)) return false;
      const hold = await tx.engagementHold.findFirst({ where: { engagementId, releasedAt: null }, select: { id: true } });
      return !hold && await hasCapability(tx, createdByUserId, 'FIELDWORK_WRITE', scope);
    };
    const refuse = async (errorCode: string) => {
      await tx.backgroundOperation.update({ where: { id: claim.id }, data: {
        state: 'FAILED', errorCode, failedAt: new Date(), attemptCount: { increment: 1 },
      } });
      return true;
    };
    if (!await authorized()) return refuse('completeness.authority-changed');
    const source = async (id: string) => {
      const dataset = await tx.periodDataset.findFirstOrThrow({ where: { id, ...scope, importState: 'SEALED' },
        select: { normalizedDatasetDigest: true, rows: { select: { accountCode: true, amount: true } } } });
      return { digest: dataset.normalizedDatasetDigest,
        rows: dataset.rows.map(row => ({ accountCode: row.accountCode, amount: row.amount.toFixed(6) })) };
    };
    const closing = await source(proof.closingId);
    const opening = proof.openingId ? await source(proof.openingId) : null;
    const journals = await tx.clientLedgerJournal.findMany({ where: { batchId: batch.id },
      select: { postingDate: true, lines: { select: { accountCode: true, functionalAmount: true } } } });
    let result: ReturnType<typeof ledgerCompleteness>;
    try {
      result = ledgerCompleteness({
        closing: closing.rows, opening: opening?.rows ?? null,
        journals: journals.map(j => ({ postingDate: uiDate(j.postingDate),
          lines: j.lines.map(l => ({ accountCode: l.accountCode, amount: l.functionalAmount.toFixed(6) })) })),
        periodStart: uiDate(batch.period.startDate), periodEnd: uiDate(batch.period.endDate),
        expectedCounts: { transactions: batch.journalCount, lines: batch.rowCount },
      });
    } catch {
      return refuse('completeness.invalid-population');
    }
    if (!await authorized()) return refuse('completeness.authority-changed');
    await tx.backgroundOperation.update({ where: { id: claim.id }, data: {
      state: 'COMPLETED', completedAt: new Date(), attemptCount: { increment: 1 }, progressRows: result.residuals.length,
      result: { ...result, id: proof.id, trialBalanceHash: closing.digest, generalLedgerHash: batch.normalizedDatasetDigest,
        openingTrialBalanceHash: opening?.digest ?? '' },
    } });
    return true;
  }, { timeout: 60000 });
}

export async function calculatePendingProofs() {
  let count = 0;
  while (count < 5 && await calculateOne()) count++;
  return count;
}
