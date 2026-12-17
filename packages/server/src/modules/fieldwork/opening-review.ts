import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ClientOpeningBridge, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { clientAcceptanceAuthority, uiDate } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { packageValidationStatus } from '../reporting/public.js';
import { periodRecordScope } from './period-evidence.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
export const openingDetails = {
  decision: { select: { period: true } },
  period: { select: { status: true, priorPeriodId: true } },
  source: { select: { calculationHash: true, currency: true, supplementaryHash: true, validations: true,
    build: { select: { firmId: true, clientId: true, engagementId: true, request: true,
      mapping: { select: { decision: { select: { periodId: true } } } } } } } },
  reviews: { orderBy: { priorRevision: 'asc' }, select: { id: true, priorRevision: true, evidenceHash: true, reviewerId: true, createdAt: true } },
} satisfies Prisma.ClientOpeningBridgeInclude;
type Bridge = Prisma.ClientOpeningBridgeGetPayload<{ include: typeof openingDetails }>;

function evidenceHash(b: ClientOpeningBridge) {
  return dotnetJsonHash({ Id: b.id, FirmId: b.firmId, ClientId: b.clientId, CurrentPeriodId: b.periodId,
    PriorPeriodId: b.priorPeriodId, SourcePackageId: b.sourcePackageId, SourceHash: b.sourceHash,
    Closing: b.priorClosing.toFixed(6), Opening: b.currentOpening.toFixed(6), Residual: b.residual.toFixed(6), EvidenceReference: b.evidence });
}

function matches(b: Bridge) {
  if (!b.source) return b.sourcePackageId === null;
  const { build, calculationHash, currency, supplementaryHash, validations } = b.source;
  const prior = b.decision.period;
  const input = build.request;
  return build.firmId === b.firmId && build.clientId === b.clientId && build.mapping.decision.periodId === prior.id &&
    !!input && typeof input === 'object' && !Array.isArray(input) && input['periodStart'] === uiDate(prior.startDate) &&
    input['periodEnd'] === uiDate(prior.endDate) && currency === prior.currency && calculationHash === b.sourceHash &&
    packageValidationStatus(supplementaryHash, validations) === 'VALIDATED';
}

export function openingState(b: Bridge, actor: Actor, authorized: boolean) {
  const prior = b.decision.period;
  const original = b.reviews[0];
  const latest = b.reviews.at(-1);
  const blocker = prior.status !== 'CLOSED' ? 'The linked prior period must be closed before opening evidence can be reviewed or used for close.' :
    !b.residual.isZero() ? 'An unexplained opening difference blocks bridge approval.' :
    !matches(b) ? 'The opening source package no longer matches the reviewed hash.' : null;
  const current = !blocker && latest?.priorRevision === prior.revision && latest.evidenceHash === evidenceHash(b);
  return {
    status: original ? 'APPROVED' : b.residual.isZero() ? 'RECONCILED' : 'UNEXPLAINED',
    priorRevision: String(prior.revision), current,
    canReview: authorized && actor.userId !== b.actorId && b.period.status === 'DRAFT' && !blocker && !current,
    reviewBlocker: blocker ?? (current ? null : original ? 'The prior closing revision changed. Review this opening evidence against the corrected close before closing the successor.' : 'The opening balance bridge needs reviewer approval.'),
    approvedBy: original?.reviewerId ?? null, approvedAt: original?.createdAt.toISOString() ?? null,
    currentReviewId: current ? latest.id : null, currentReviewerId: current ? latest.reviewerId : null,
    currentReviewedAt: current ? latest.createdAt.toISOString() : null,
  };
}

export async function openingBlocker(tx: Tx, actor: Actor, clientId: string, periodId: string, engagements: string[]) {
  const b = await tx.clientOpeningBridge.findFirst({ where: { firmId: actor.firmId, clientId, periodId }, include: openingDetails });
  if (!b || b.period.priorPeriodId !== b.priorPeriodId || !b.reviews.length) return {
    code: 'opening-bridge.not-current', detail: 'A reviewed opening balance bridge for the linked prior period is required before close.',
  };
  if (b.source && !engagements.includes(b.source.build.engagementId)) throw denied();
  const state = openingState(b, actor, false);
  return state.current ? null : { code: 'opening-bridge.prior-close-changed', detail: state.reviewBlocker! };
}

const input = z.strictObject({ reviewed: z.literal(true), sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  priorRevision: z.string().regex(/^\d{1,19}$/).transform(v => BigInt(v)).refine(n => n >= 2n && n <= 9223372036854775807n).nullish(),
  reason: z.string().max(2000).trim().refine(s => !s.includes('\0')).nullish() });

export async function approveOpening(actor: Actor, clientId: string, bridgeId: string, body: unknown) {
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  const v = parsed.data;
  const { firmId, userId } = actor;
  if (!await clientAcceptanceAuthority(actor, 'ADJUSTMENT_POST', clientId)) throw denied();
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${firmId}::uuid FOR UPDATE`;
    await lockStaffSession(tx, actor);
    await tx.$queryRaw`SELECT "userId" FROM "Membership" WHERE "firmId" = ${firmId}::uuid AND "clientId" = ${clientId}::uuid
      AND "userId" = ${userId}::uuid ORDER BY "engagementId" FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM "RoleGrant" WHERE "firmId" = ${firmId}::uuid AND "userId" = ${userId}::uuid
      AND "revokedAt" IS NULL ORDER BY id FOR SHARE`;
    const b = await tx.clientOpeningBridge.findFirst({ where: { firmId, clientId, id: bridgeId }, include: openingDetails });
    if (!b || b.actorId === userId) throw denied();
    const scope = await periodRecordScope(tx, actor, b.periodId);
    const authorized = async () => (await periodAuthority(tx, actor, clientId, scope.engagements)).length === scope.engagements.length;
    if (!await authorized() || b.source && !scope.engagements.includes(b.source.build.engagementId)) throw denied();
    if (v.sourceHash !== b.sourceHash || !matches(b)) throw new UiError(400, 'generation.stale');
    if (b.period.status !== 'DRAFT' || b.period.priorPeriodId !== b.priorPeriodId) throw new UiError(400, 'state.protected');
    const prior = b.decision.period;
    if (!b.residual.isZero() || prior.status !== 'CLOSED') throw new UiError(400, 'gate.blocked');
    if ((v.priorRevision ?? 2n) !== prior.revision) throw new UiError(400, 'revision.stale');
    if (b.reviews.at(-1)?.priorRevision === prior.revision) throw new UiError(400, 'state.protected');
    const reason = b.reviews.length ? v.reason : 'Initial opening bridge review';
    if (!reason) throw new UiError(400, 'gate.blocked');
    const id = randomUUID(), hash = evidenceHash(b);
    await tx.auditEvent.createMany({ data: scope.engagements.map(engagementId => ({ engagementId, actorId: userId,
      action: 'CLIENT_OPENING_REVIEW', payload: { bridgeId, reviewId: id, priorRevision: String(prior.revision), evidenceHash: hash } })) });
    await tx.clientOpeningReview.create({ data: { id, bridgeId, reviewerId: userId, priorPeriodId: prior.id,
      priorRevision: prior.revision, evidenceHash: hash, reason } });
    await requireStaffSession(tx, actor);
    if (!await authorized() || JSON.stringify(scope) !== JSON.stringify(await periodRecordScope(tx, actor, b.periodId))) throw denied();
  });
}

export async function periodAuthority(tx: Tx, actor: Actor, clientId: string, engagements: string[]) {
  const at = new Date();
  if (!await clientAcceptanceAuthority(actor, 'ADJUSTMENT_POST', clientId, at, tx)) return [];
  return tx.membership.findMany({ where: { firmId: actor.firmId, clientId, userId: actor.userId,
    engagementId: { in: engagements }, role: { in: ['APPROVER', 'REVIEWER'] },
    engagement: { state: { in: ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'] },
      client: { status: { not: 'ARCHIVED' } }, holds: { none: { releasedAt: null } } } },
    select: { engagementId: true, role: true } });
}
