import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { uiDate } from '../../platform/ui-scope.js';
import { JournalTotals, ledgerCompleteness } from './ledger-completeness.js';
import { canEditTrialBalance } from './trial-balance-state.js';

export const BUILD_PROOF = 'BuildGeneralLedgerCompleteness.v1';

// Prisma uses the composite journal keys to load lines. Bound each IN list even for streamed batches.
export async function proofJournals(tx: Prisma.TransactionClient, batchId: string) {
  const journals = new JournalTotals();
  let after: string | undefined;
  for (;;) {
    const page = await tx.clientLedgerJournal.findMany({
      where: { batchId, ...(after && { id: { gt: after } }) }, orderBy: { id: 'asc' }, take: 1000,
      select: { id: true, postingDate: true, lines: { select: { accountCode: true, functionalAmount: true } } },
    });
    for (const journal of page) {
      const postingDate = uiDate(journal.postingDate);
      const lines = journal.lines.map(line => ({ accountCode: line.accountCode, amount: line.functionalAmount.toFixed(6) }));
      try {
        journals.add({ postingDate, lines });
      } catch {
        // Invalid sealed amounts or accounts are terminal. Database failures still propagate.
        return null;
      }
    }
    if (page.length < 1000) return journals;
    after = page[page.length - 1]!.id;
  }
}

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
    const journals = await proofJournals(tx, batch.id);
    if (!journals) return refuse('completeness.invalid-population');
    let result: ReturnType<typeof ledgerCompleteness>;
    try {
      result = ledgerCompleteness({
        closing: closing.rows, opening: opening?.rows ?? null,
        journals,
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
