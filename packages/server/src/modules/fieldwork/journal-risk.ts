import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { GL_EXPLICIT_FLAGS, GL_PROFILE } from './ledger-csv.js';
import { accountingGeneration, selectedLedger } from './period-acceptance.js';
import { requireIntakeScope, type IntakeScope } from './period-ui.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { analyzeJournalRisk, decodeJournalRiskAnalysis, JournalRiskInputError,
  type JournalRiskTransaction } from './journal-risk-analysis.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'revision.stale', 'The selected ledger changed. Review the current source and retry.');
const blocked = () => new UiError(400, 'gate.blocked',
  'Choose a current, independently accepted ledger with explicit manual and year-end indicators on every imported line.');

async function authority(tx: Tx, actor: Actor, scope: IntakeScope) {
  if (!actor.staff || actor.firmId !== scope.firmId) return false;
  const { userId } = actor;
  const user = await tx.user.findFirst({ where: { id: userId, active: true,
    role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] } }, select: { role: true } });
  if (!user || !await tx.membership.findFirst({ where: { ...scope, userId, role: user.role }, select: { userId: true } })) return false;
  const now = new Date();
  for (const capability of ['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'JOURNAL_RISK_ANALYZE'] as const)
    if (!await planningCapability(tx, userId, capability, scope, now)) return false;
  return true;
}

// This profile proves explicit operator-supplied fields, not the truth of a judgment.
// The trigger checks the complete per-line manifest against sealed native rows.
async function eligible(tx: Tx, scope: IntakeScope, batchId: string) {
  const batch = await tx.clientLedgerBatch.findFirst({ where: { ...scope, id: batchId, importState: 'SEALED' },
    select: { parserVersion: true, profileVersion: true, rowCount: true, journalCount: true, currency: true,
      rawFileSha256: true, normalizedDatasetDigest: true, reviewRevision: true, importedByUserId: true, periodId: true,
      period: { select: { startDate: true, endDate: true, currency: true, revision: true, status: true } } } });
  if (!batch) throw denied();
  if (batch.parserVersion !== GL_EXPLICIT_FLAGS || batch.profileVersion !== GL_PROFILE ||
      batch.period.currency !== batch.currency || !['DRAFT', 'ACTIVE'].includes(batch.period.status) ||
      batch.journalCount < 1 || batch.journalCount > 5000 || batch.rowCount < batch.journalCount || batch.rowCount > 5000) return null;
  const { firmId, clientId, engagementId } = scope;
  const engagement = await tx.engagement.findFirst({ where: { id: engagementId, firmId, clientId,
    holds: { none: { releasedAt: null } } }, select: { version: true, state: true } });
  if (!engagement || !canEditTrialBalance(engagement.state)) return null;
  const { client, inputGeneration } = await accountingGeneration(tx, scope);
  if (client.status !== 'ACTIVE') return null;
  const selected = await selectedLedger(tx, scope, batch.periodId, inputGeneration);
  if (!selected || selected.importBatchId !== batchId || selected.acceptedByUserId === batch.importedByUserId ||
      selected.sourceIdentityHash !== batch.normalizedDatasetDigest) return null;
  const proof = await tx.clientLedgerRiskProvenance.findFirst({ where: { ...scope, batchId, parserVersion: GL_EXPLICIT_FLAGS,
    rawFileSha256: batch.rawFileSha256, normalizedDatasetDigest: batch.normalizedDatasetDigest,
    reviewRevision: batch.reviewRevision, journalCount: batch.journalCount, rowCount: batch.rowCount }, select: { batchId: true } });
  return proof ? { batch, selected, engagement } : null;
}

export async function canAnalyzeJournalRisk(tx: Tx, actor: Actor, scope: IntakeScope, batchId: string) {
  return await authority(tx, actor, scope) && !!await eligible(tx, scope, batchId);
}

function checked<T>(read: () => T) {
  try { return read(); }
  catch (e) {
    if (e instanceof JournalRiskInputError) throw new UiError(400, e.code, e.message);
    throw e;
  }
}

export async function journalRiskAnalysis(actor: Actor, engagementId: string, body: unknown) {
  const request = checked(() => decodeJournalRiskAnalysis(body));
  const { clientId, importBatchId } = request;
  const read = () => db.$transaction(async tx => {
    await requireStaffSession(tx, actor);
    const scope = await requireIntakeScope(tx, actor, engagementId, false);
    if (scope.clientId !== clientId || !await authority(tx, actor, scope)) throw denied();
    const basis = await eligible(tx, scope, importBatchId);
    if (!basis) throw blocked();
    const { period, journalCount, rowCount } = basis.batch;
    const transactions = await tx.$queryRaw<(JournalRiskTransaction & { lineCount: number })[]>`
      SELECT j.id AS "transactionId", j."stableJournalId", to_char(j."postingDate", 'YYYY-MM-DD') AS "postingDate",
             j."isManual", j."isYearEnd", j."sourceUser", j."sourceSystem", j."reversalReference",
             count(*)::int AS "lineCount", sum(l.debit)::text AS "debitTotal"
      FROM "ClientLedgerBatch" b
      JOIN "ClientLedgerJournal" j ON j."batchId"=b.id
      JOIN "ClientLedgerLine" l ON l."batchId"=b.id AND l."journalId"=j.id
      WHERE b.id=${importBatchId}::uuid AND b."firmId"=${actor.firmId}::uuid
        AND b."clientId"=${clientId}::uuid AND b."engagementId"=${engagementId}::uuid AND b."importState"='SEALED'
      GROUP BY j.id ORDER BY j."postingDate", j."stableJournalId", j.id LIMIT 5001`;
    if (transactions.length !== journalCount || transactions.reduce((n, t) => n + t.lineCount, 0) !== rowCount) throw blocked();
    const value = checked(() => analyzeJournalRisk(request, transactions, {
      startDate: uiDate(period.startDate), endDate: uiDate(period.endDate),
    }));
    return { basis, value };
  }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
  const first = await read();
  const fresh = await read();
  if (!isDeepStrictEqual(first, fresh)) throw stale();
  return { value: fresh.value };
}
