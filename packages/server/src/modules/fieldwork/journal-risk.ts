import { randomUUID } from 'node:crypto';
import { digest } from './period-journal.js';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { GL_EXPLICIT_FLAGS, GL_PROFILE, GL_STREAM_FLAGS } from './ledger-csv.js';
import { accountingGeneration, selectedLedger } from './period-acceptance.js';
import { lockPeriodWork, requireIntakeScope, type IntakeScope } from './period-ui.js';
import { canEditTrialBalance } from './trial-balance-state.js';
import { analyzeJournalRisk, decodeJournalRiskAnalysis, decodeJournalRiskFlag, JournalRiskInputError,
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
  const strict = (batch.parserVersion === GL_EXPLICIT_FLAGS && batch.profileVersion === GL_PROFILE) ||
    (batch.parserVersion === GL_STREAM_FLAGS && batch.profileVersion === 'gl-stream-v2');
  if (!strict ||
      batch.period.currency !== batch.currency || !['DRAFT', 'ACTIVE'].includes(batch.period.status) ||
      batch.journalCount < 1 || batch.journalCount > 5000 || batch.rowCount < batch.journalCount ||
      batch.rowCount > (batch.parserVersion === GL_STREAM_FLAGS ? 500000 : 5000)) return null;
  const { firmId, clientId, engagementId } = scope;
  const engagement = await tx.engagement.findFirst({ where: { id: engagementId, firmId, clientId,
    holds: { none: { releasedAt: null } } }, select: { version: true, state: true } });
  if (!engagement || !canEditTrialBalance(engagement.state)) return null;
  const { client, inputGeneration } = await accountingGeneration(tx, scope);
  if (client.status !== 'ACTIVE') return null;
  const selected = await selectedLedger(tx, scope, batch.periodId, inputGeneration);
  if (!selected || selected.importBatchId !== batchId || selected.acceptedByUserId === batch.importedByUserId ||
      selected.sourceIdentityHash !== batch.normalizedDatasetDigest) return null;
  const proof = await tx.clientLedgerRiskProvenance.findFirst({ where: { ...scope, batchId, parserVersion: batch.parserVersion,
    rawFileSha256: batch.rawFileSha256, normalizedDatasetDigest: batch.normalizedDatasetDigest,
    reviewRevision: batch.reviewRevision, journalCount: batch.journalCount, rowCount: batch.rowCount }, select: { batchId: true } });
  return proof ? { batch, selected, engagement } : null;
}

async function mayRecord(tx: Tx, actor: Actor, scope: IntakeScope) {
  return planningCapability(tx, actor.userId, 'JOURNAL_RISK_RECORD', scope, new Date());
}

export async function journalRiskPermissions(tx: Tx, actor: Actor, scope: IntakeScope, batchId: string) {
  const canAnalyzeJournalRisk = await authority(tx, actor, scope) && !!await eligible(tx, scope, batchId);
  return { canAnalyzeJournalRisk, nativeJournalRiskReadOnly: !canAnalyzeJournalRisk || !await mayRecord(tx, actor, scope) };
}

// The source wire carries neither a replay key nor calculation parameters. Never
// infer that the submitted rule, reason or score came from, or was validated by,
// a particular calculation. One immutable staff observation per journal/rule.
export async function recordJournalRisk(actor: Actor, engagementId: string, body: unknown) {
  const { clientId, importBatchId: batchId, ...facts } = checked(() => decodeJournalRiskFlag(body));
  const initial = await requireIntakeScope(db, actor, engagementId, false);
  if (initial.clientId !== clientId) throw denied();
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, initial);
    const authorize = async () => {
      await requireStaffSession(tx, actor);
      const scope = await requireIntakeScope(tx, actor, engagementId, false);
      if (!isDeepStrictEqual(scope, initial) || !await authority(tx, actor, scope) || !await mayRecord(tx, actor, scope)) throw denied();
    };
    await authorize();
    const basis = await eligible(tx, initial, batchId);
    const { transactionId, ruleCode } = facts;
    if (!basis || !await tx.clientLedgerJournal.findFirst({ where: { id: transactionId, batchId }, select: { id: true } })) throw denied();

    const actorId = actor.userId, actorEpoch = BigInt(actor.generation);
    const requestHash = digest({ schema: 'native-journal-indicator.v1', ...initial, actorId, batchId, ...facts });
    const previous = await tx.nativeJournalRiskFlagPreparation.findFirst({
      where: { ...initial, actorId, batchId, transactionId, ruleCode },
      select: { actorEpoch: true, requestHash: true, evidenceId: true },
    });
    if (previous) {
      if (previous.actorEpoch !== actorEpoch) throw new UiError(409, 'generation.stale');
      if (previous.requestHash !== requestHash) throw new UiError(409, 'idempotency.conflict',
        'This journal already has a different indicator for that author and rule. Inspect the retained evidence.');
      await authorize();
      return { value: previous.evidenceId };
    }

    const { batch, selected, engagement } = basis;
    const evidenceId = randomUUID();
    await tx.nativeJournalRiskFlagPreparation.create({ data: {
      id: randomUUID(), evidenceId, ...initial, actorId, actorEpoch, requestHash, ...facts,
      periodId: batch.periodId, batchId, sourceDecisionId: selected.decisionId, sourceIdentityHash: selected.sourceIdentityHash,
      engagementVersion: engagement.version, periodRevision: batch.period.revision, inputGeneration: BigInt(selected.inputGeneration),
    } });
    // The database projects OPEN evidence only AFTER the actual origin insert.
    // Neither this command nor the source identity establishes a professional review.
    if (!await tx.retainedJournalRisk.findFirst({ where: { id: evidenceId, batchId, transactionId, status: 'OPEN',
      ruleCode, createdByUserId: actorId, reviewedByUserId: null, reviewedAt: null }, select: { id: true } }) ||
        !isDeepStrictEqual(basis, await eligible(tx, initial, batchId))) throw stale();
    await authorize();
    return { value: evidenceId };
  }, { isolationLevel: 'ReadCommitted', timeout: 15000 });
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
