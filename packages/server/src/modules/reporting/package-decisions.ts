import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { planningCapability, roleCapabilityAllowed, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork } from '../fieldwork/public.js';
import { packageReviewContext } from './cash-review.js';
import { presentationContext } from './package-presentation.js';
import { invalidPackage } from './package-request.js';
import { statementHash } from './statement-json.js';
import { currentStatementPin } from './statement-pins.js';

export const stages = ['MANAGEMENT_APPROVAL', 'ACCOUNTING_REVIEW', 'PARTNER_APPROVAL'] as const;
const decisions = ['APPROVED', 'CHANGES_REQUIRED', 'REJECTED'] as const;
const code = z.string().trim().toUpperCase();
const id = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const input = z.strictObject({
  requestId: id, expectedLatestDecisionId: id.nullable(), stage: code.pipe(z.enum(stages)), decision: code.pipe(z.enum(decisions)),
  evidenceMode: code.pipe(z.enum(['SIGNED_IN', 'OFFLINE'])), evidenceReference: z.string().trim().min(1).max(2000).regex(/^[^\0]+$/),
  comment: z.string().trim().max(4000).regex(/^[^\0]*$/).nullish().transform(v => v ?? ''),
  presentationRevisionId: id, presentationCompositionId: id, compositionManifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  targetArtifactVersion: z.string().trim().max(120).nullish(),
});
const denied = () => new UiError(403, 'scope.denied');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const stale = () => new UiError(409, 'revision.stale', 'Reload the package and select the current composition before deciding.');
const conflict = () => new UiError(409, 'idempotency.conflict');

export async function assignedPartner(tx: Prisma.TransactionClient, userId: string, scope: Scope) {
  const at = new Date();
  const member = await tx.membership.findFirst({ where: { ...scope, userId, role: 'APPROVER', user: { active: true } },
    select: { role: true, user: { select: { role: true } } } });
  return !!member && roleCapabilityAllowed(member.role, 'ADJUSTMENT_POST', member.user.role) &&
    !!await tx.roleGrant.findFirst({ where: { ...scope, userId, capability: 'ADJUSTMENT_POST',
      grantedAt: { lte: at }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] }, select: { id: true } });
}

async function allowedStages(tx: Prisma.TransactionClient, actor: Actor, scope: Scope) {
  const allowed: string[] = [];
  if (!actor.staff) return allowed;
  const post = await planningCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope);
  if (post || await planningCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope)) allowed.push(stages[0]);
  if (post) {
    allowed.push(stages[1]);
    if (await assignedPartner(tx, actor.userId, scope)) allowed.push(stages[2]);
  }
  return allowed;
}

export async function packageDecisions(actor: Actor, scope: Scope, packageId: string, packageHash: string, validated: boolean) {
  const reviewStages = validated ? await allowedStages(db, actor, scope) : [];
  const rows = await db.packageDecision.findMany({ where: { packageId, package: { build: scope } },
    orderBy: { sequence: 'desc' }, take: 500, select: { id: true, stage: true, decision: true, evidenceMode: true,
      evidenceReference: true, decidedAt: true, compositionId: true, composition: { select: { pinId: true, manifestDigest: true } } } });
  return { canReview: reviewStages.length > 0, reviewStages, reviewDecisions: validated ? decisions : [],
    reviews: rows.reverse().map(({ composition, ...row }) => ({ ...row, packageHash, decidedAt: row.decidedAt.toISOString(),
      presentationRevisionId: composition?.pinId ?? null, compositionManifestDigest: composition?.manifestDigest ?? null })) };
}

export async function recordPackageDecision(actor: Actor, packageId: string, body: unknown) {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw invalidPackage('Choose a sealed presentation and provide a decision and evidence reference.');
  const data = parsed.data;
  const { stage, decision, evidenceMode, evidenceReference, comment, requestId, presentationRevisionId: pinId,
    presentationCompositionId: compositionId, expectedLatestDecisionId: previousId } = data;
  if (stage === stages[0] && evidenceMode !== 'OFFLINE') throw denied();
  if (stage !== stages[0] && evidenceMode !== 'SIGNED_IN') throw invalidPackage('Offline evidence is only supported for management approval.');
  if (data.targetArtifactVersion && data.targetArtifactVersion !== 'statement-presentation.pdf.v1.' + pinId.replaceAll('-', '')) throw stale();
  const requestHash = statementHash({ ...data, targetArtifactVersion: data.targetArtifactVersion ?? null });
  return db.$transaction(async tx => {
    const { scope } = await packageReviewContext(actor, packageId, tx);
    await lockPeriodWork(tx, actor, scope);
    await packageReviewContext(actor, packageId, tx);
    if (!(await allowedStages(tx, actor, scope)).includes(stage)) throw denied();
    const prior = await tx.packageDecision.findUnique({ where: { packageId_requestId: { packageId, requestId } } });
    if (prior) {
      if (prior.actorId !== actor.userId || prior.requestHash !== requestHash) throw conflict();
      return { value: prior.id };
    }
    const open = await tx.engagement.findFirst({ where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId,
      state: { in: ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'] }, client: { status: { not: 'ARCHIVED' } },
      holds: { none: { releasedAt: null } } }, select: { id: true } });
    if (!open) throw blocked('This engagement is closed to formal review.');
    const pin = await tx.statementPin.findFirst({ where: { id: pinId, packageId, package: { build: scope },
      predecessorId: { not: null }, composition: { id: compositionId, manifestDigest: data.compositionManifestDigest } } });
    if (!pin) throw stale();
    const c = await presentationContext(tx, actor, packageId, { layoutVersionId: pin.layoutId });
    if (!c.validated || !currentStatementPin(c, pin)) throw stale();
    // The immutable composition trigger verifies all three retained render identities and digests.
    if (evidenceMode === 'SIGNED_IN' && await tx.packageDecision.findFirst({ where: { packageId, actorId: actor.userId,
      stage: { not: stage }, evidenceMode, decision: 'APPROVED' } })) throw blocked('A different person must decide this stage.');
    const latest = await tx.packageDecision.findFirst({ where: { compositionId }, orderBy: { sequence: 'desc' } });
    if ((latest?.id ?? null) !== previousId) throw stale();
    // A new upstream decision invalidates every older downstream approval, including after reapproval.
    let predecessor = 0;
    for (const name of stages) {
      const last = await tx.packageDecision.findFirst({ where: { compositionId, stage: name }, orderBy: { sequence: 'desc' } });
      if (name === stage) {
        if (last?.decision === decision && (decision !== 'APPROVED' || last.sequence > predecessor)) throw conflict();
        break;
      }
      if (last?.decision !== 'APPROVED' || last.sequence <= predecessor) throw blocked('A current ' + name + ' approval is required.');
      predecessor = last.sequence;
    }
    const tail = await tx.packageDecision.findFirst({ where: { packageId }, orderBy: { sequence: 'desc' }, select: { sequence: true } });
    const record = await tx.packageDecision.create({ data: { id: randomUUID(), packageId, compositionId, actorId: actor.userId,
      requestId, requestHash, previousId, sequence: (tail?.sequence ?? 0) + 1, stage, decision, evidenceMode, evidenceReference, comment } });
    await tx.auditEvent.create({ data: { actorId: actor.userId, engagementId: scope.engagementId, action: 'PACKAGE_DECISION_RECORDED',
      payload: { packageId, compositionId, pinId, manifestDigest: data.compositionManifestDigest, decisionId: record.id,
        previousId, stage, decision, evidenceMode, requestHash } } });
    await requireStaffSession(tx, actor);
    return { value: record.id };
  }, { timeout: 20000 });
}
