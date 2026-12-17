import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { openingBlocker, periodAuthority, periodRecordScope } from '../fieldwork/public.js';
import { assignedPartner, stages } from './package-decisions.js';
import { presentationContext } from './package-presentation.js';
import { statementHash } from './statement-json.js';
import { currentStatementPin } from './statement-pins.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');

async function currentApproval(tx: Tx, actor: Actor, packageId: string) {
  const latest = await Promise.all(stages.map(stage => tx.packageDecision.findFirst({
    where: { packageId, stage }, orderBy: { sequence: 'desc' },
    select: { decision: true, compositionId: true, sequence: true, actorId: true, evidenceMode: true },
  })));
  const [management, accounting, partner] = latest;
  const compositionId = management?.compositionId;
  if (!compositionId || !accounting || !partner?.actorId || accounting.actorId === partner.actorId ||
      accounting.evidenceMode !== 'SIGNED_IN' || partner.evidenceMode !== 'SIGNED_IN' ||
      latest.some(d => d?.decision !== 'APPROVED' || d.compositionId !== compositionId) ||
      management.sequence >= accounting.sequence || accounting.sequence >= partner.sequence) return false;
  const seal = await tx.statementComposition.findFirst({ where: { id: compositionId,
    pin: { packageId, predecessorId: { not: null } } }, include: { pin: true } });
  if (!seal) return false;
  const { pin } = seal;
  const c = await presentationContext(tx, actor, packageId, { layoutVersionId: pin.layoutId });
  if (!c.validated || !currentStatementPin(c, pin) || !await assignedPartner(tx, partner.actorId, c.scope)) return false;
  // Verify all retained bytes in PostgreSQL without transferring the three documents to the API.
  const files = await tx.$queryRaw<{ format: string; id: string; digest: string }[]>`
    SELECT r.format, r.id, r.digest FROM "StatementArtifact" a JOIN "StatementRender" r
      ON r.id = a."renderId" AND r."pinId" = a."pinId" AND r.format = a.format
    WHERE a."pinId" = ${pin.id}::uuid AND r.state = 'COMPLETED' AND octet_length(r.bytes) > 0
      AND encode(sha256(r.bytes), 'hex') = r.digest`;
  const Formats = ['pdf', 'docx', 'xlsx'].map(Format => {
    const file = files.find(f => f.format === Format);
    return file ? { Format, ArtifactId: file.id, ArtifactSha256Hex: file.digest } : null;
  });
  return Formats.every(Boolean) && statementHash({ Version: 'statement-composition.v1', PresentationRevisionId: pin.id,
    PackageCalculationHash: c.metadata.packageCalculationHash, Formats }) === seal.manifestDigest;
}

async function evaluate(tx: Tx, actor: Actor, clientId: string, periodId: string) {
  const scope = await periodRecordScope(tx, actor, periodId);
  if (scope.clientId !== clientId) throw denied();
  const { firmId } = scope;
  const period = await tx.clientReportingPeriod.findFirstOrThrow({ where: { firmId, clientId, id: periodId } });
  const where = { firmId, clientId, periodId };
  const packages = await tx.financialPackage.findMany({ where: { build: { firmId, clientId,
    mapping: { decision: { periodId } } } }, select: { id: true, build: { select: { engagementId: true } } } });
  // A partial view could disclose restricted blockers or incorrectly report a clean period.
  const hidden = { ...where, engagementId: { notIn: scope.engagements } };
  if (packages.some(p => !scope.engagements.includes(p.build.engagementId)) ||
      await tx.retainedReconciliation.count({ where: hidden }) ||
      await tx.specialistSchedule.count({ where: hidden }) ||
      await tx.retainedAnalyticalReview.count({ where: hidden }) ||
      await tx.retainedJournalRisk.count({ where: { batch: hidden } })) throw denied();
  const blockers: { code: string; detail: string }[] = [];
  const block = (code: string, detail: string) => blockers.push({ code, detail });
  if (period.status === 'CLOSED') block('period.already-closed', 'The reporting period is already closed.');
  else {
    if (period.priorPeriodId) {
      const opening = await openingBlocker(tx, actor, clientId, periodId, scope.engagements);
      if (opening) blockers.push(opening);
    }
    const unresolved = { notIn: ['APPROVED', 'REJECTED'] };
    if (await tx.retainedReconciliation.count({ where: { ...where, status: { not: 'APPROVED' } } }))
      block('reconciliations.unapproved', 'Unapproved accounting reconciliations block period close.');
    if (await tx.retainedReconciliation.count({ where: { ...where, status: 'APPROVED' } }))
      block('reconciliations.independent-control-missing',
        'An approved generic reconciliation has no retained identity for a distinct independent control source; current period-close readiness is blocked.');
    if (await tx.specialistSchedule.count({ where }) ||
        await tx.retainedValuation.count({ where: { reconciliation: where, status: unresolved } }) ||
        await tx.retainedAnalyticalReview.count({ where: { ...where, status: unresolved } }))
      block('analysis.unreviewed', 'Unreviewed accounting analysis evidence blocks period close.');
    if (await tx.retainedJournalRisk.count({ where: { batch: where, status: 'OPEN' } }))
      block('journal-risk.open', 'Open journal-risk flags block period close.');
    for (const p of packages) {
      try {
        if (await currentApproval(tx, actor, p.id)) continue;
      } catch (error) {
        if (!(error instanceof UiError) || ![400, 409].includes(error.getStatus())) throw error;
      }
      block('packages.not-current',
        'Every financial package for the period needs current management, accounting, and partner approval with no failed blocking validations.');
      break;
    }
  }
  const members = await periodAuthority(tx, actor, clientId, scope.engagements);
  const canDecideClose = members.length === scope.engagements.length;
  const canReopen = canDecideClose && members.every(m => m.role === 'APPROVER');
  return { scope, report: { periodId, periodCode: period.periodCode, periodStatus: period.status, canClose: !blockers.length,
    packageCount: packages.length, blockers, canDecideClose, canReopen } };
}

export async function periodReadiness(actor: Actor, clientId: string, periodId: string) {
  const { scope, report } = await db.$transaction(tx => evaluate(tx, actor, clientId, periodId),
    { isolationLevel: 'RepeatableRead', timeout: 20000 });
  if (JSON.stringify(scope) !== JSON.stringify(await periodRecordScope(db, actor, periodId))) throw denied();
  return report;
}

const input = z.strictObject({
  reviewed: z.literal(true), reason: z.string().max(2000).trim().min(1).refine(v => !v.includes('\0')),
  revision: z.string().regex(/^[0-9]{1,19}$/).transform(v => BigInt(v)).refine(v => v > 0n && v < 9223372036854775807n),
});

export async function decidePeriod(actor: Actor, clientId: string, periodId: string, action: 'CLOSE' | 'REOPEN', body: unknown) {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const { revision, reason } = parsed.data;
  const { firmId, userId } = actor;
  const initial = await periodRecordScope(db, actor, periodId);
  if (initial.clientId !== clientId) throw denied();
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ClientReportingPeriod" WHERE id = ${periodId}::uuid
      AND "clientId" = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid
      AND ("userId" = ${userId}::uuid OR role = 'APPROVER') ORDER BY "userId","engagementId" FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "firmId" = ${firmId}::uuid AND "revokedAt" IS NULL
      AND ("userId" = ${userId}::uuid OR ("clientId" = ${clientId}::uuid AND capability = 'ADJUSTMENT_POST')) ORDER BY id FOR SHARE`;
    const { scope, report } = await evaluate(tx, actor, clientId, periodId);
    if (!(action === 'CLOSE' ? report.canDecideClose : report.canReopen)) throw denied();
    if (scope.revision !== String(revision)) throw new UiError(400, 'revision.stale');
    if (action === 'CLOSE' && report.periodStatus === 'CLOSED') throw new UiError(400, 'state.protected');
    if (action === 'CLOSE' && report.blockers.some(b => b.code === 'opening-bridge.prior-close-changed'))
      throw new UiError(400, 'generation.stale');
    if (action === 'CLOSE' ? !report.canClose : report.periodStatus !== 'CLOSED') throw new UiError(400, 'gate.blocked');
    const id = randomUUID();
    const next = revision + 1n;
    await tx.auditEvent.createMany({ data: scope.engagements.map(engagementId => ({ engagementId, actorId: userId,
      action: 'CLIENT_PERIOD_' + action, payload: { clientId, periodId, decisionId: id, revision: String(next) } })) });
    await tx.clientPeriodDecision.create({ data: { id, firmId, clientId, periodId, actorId: userId, revision: next, action, reason } });
    await requireStaffSession(tx, actor);
    if ((await periodAuthority(tx, actor, clientId, scope.engagements)).length !== scope.engagements.length) throw denied();
  }, { timeout: 20000 });
}
