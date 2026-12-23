import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import { jsonText } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, lockFirm, refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import { dayOf, firmStaff, isoDay, planningReader, todayDay, trimText } from './resource-planning.js';
import { firmAdministrator } from '../../platform/authorization.js';
import type { Tx } from './resource-planning.js';

/**
 * Independent administrative review of a retained certification (source ResourcePlanningService.CertificationReviews):
 * a decision binds the exact source snapshot by a versioned digest and the next review revision; it never assigns a role
 * or rewrites past staffing. Readers are the firm-wide planner or Administrator; deciders are a firm-wide Administrator
 * who neither holds nor recorded the certification (docs/parity D-P30).
 */
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;
type Source = {
  id: string; firmId: string; userId: string; name: string; issuer: string | null; expiresOn: Date | null; recordedAt: Date;
  recordedByUserId: string;
};
type Review = {
  id: string; firmId: string; certificationId: string; revision: bigint; subjectUserId: string; decision: string;
  reviewedByUserId: string; reviewedAt: Date; evidenceReference: string; reason: string; sourceDigest: string;
};

const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
// A retained .NET default DateTimeOffset is a missing source timestamp, not a dated certification.
const UNRECORDED_CERTIFICATION_AT = Date.parse('0001-01-01T00:00:00.000Z');

/** .NET DateTimeOffset round-trip ("O") text of a UTC instant: seven fractional digits and an explicit offset. */
export const roundTripUtc = (instant: Date) => instant.toISOString().replace(/\.(\d{3})Z$/, '.$10000+00:00');

/** Source StaffCertificationEvidence.SourceDigest: every retained source field, culture-independent, schema version 1. */
export function certificationSourceDigest(source: Source): string {
  const str = (value: string | null) => value === null ? 'null' : jsonText(value);
  const json = `{"schemaVersion":1,"id":${str(source.id)},"firmId":${str(source.firmId)},"userId":${str(source.userId)},` +
    `"name":${str(source.name)},"issuer":${str(source.issuer)},` +
    `"expiresOn":${str(source.expiresOn === null ? null : isoDay(dayOf(source.expiresOn)))},` +
    `"recordedAt":${str(roundTripUtc(source.recordedAt))},"recordedByUserId":${str(source.recordedByUserId)}}`;
  return createHash('sha256').update(json).digest('hex');
}

/** Source StaffCertificationEvidence.IsApplicable for the effective (latest) decision. */
export function certificationApplicable(source: Source, decision: Review | null, asOfDay: number): boolean {
  if (decision === null || decision.decision !== 'VERIFIED' || trimText(source.name) === '' ||
      decision.firmId !== source.firmId || decision.certificationId !== source.id || decision.subjectUserId !== source.userId ||
      decision.reviewedByUserId === source.recordedByUserId || decision.reviewedByUserId === source.userId ||
      decision.reviewedAt < source.recordedAt || dayOf(decision.reviewedAt) > asOfDay ||
      trimText(decision.evidenceReference) === '' || trimText(decision.reason) === '' ||
      (source.expiresOn !== null && dayOf(source.expiresOn) < asOfDay))
    return false;
  return decision.sourceDigest === certificationSourceDigest(source);
}

/** Source GetCertificationReviewAsync: the exact current source and its latest administrative decision. */
export async function certificationReview(actor: Actor, certificationId: string) {
  if (!(await planningReader(actor))) throw denied();
  const source = await db.staffCertification.findFirst({ where: { firmId: actor.firmId, id: certificationId } });
  if (!source) throw denied();
  const latest = await db.staffCertificationReview.findFirst({
    where: { firmId: actor.firmId, certificationId: source.id }, orderBy: { revision: 'desc' },
  });
  const admin = await firmAdministrator(actor);
  const today = todayDay();
  if (!(await planningReader(actor))) throw denied();
  return {
    certificationId: source.id, subjectUserId: source.userId, name: source.name, issuer: source.issuer,
    expiresOn: source.expiresOn === null ? null : isoDay(dayOf(source.expiresOn)), recordedByUserId: source.recordedByUserId,
    recordedAt: source.recordedAt.toISOString(), sourceDigest: certificationSourceDigest(source),
    revision: latest === null ? 0 : Number(latest.revision),
    latestReview: latest === null ? null : {
      id: latest.id, revision: Number(latest.revision), decision: latest.decision, reviewerUserId: latest.reviewedByUserId,
      reviewedAt: latest.reviewedAt.toISOString(), evidenceReference: latest.evidenceReference, reason: latest.reason,
      sourceDigest: latest.sourceDigest,
    },
    verifiedForCurrentSource: certificationApplicable(source, latest, today),
    expired: source.expiresOn !== null && dayOf(source.expiresOn) < today,
    canReview: admin && actor.userId !== source.userId && actor.userId !== source.recordedByUserId,
  };
}

export type ReviewCertificationRequest = {
  certificationId: string; requestId: string; sourceDigest: string | null; expectedRevision: bigint; decision: string | null;
  evidenceReference: string | null; reason: string | null;
};

/** Source request digest: JsonSerializer over the anonymous request projection (PascalCase, default encoder). */
export function certificationRequestDigest(actor: Actor, request: ReviewCertificationRequest, decision: string, reference: string, reason: string) {
  const str = (value: string | null) => value === null ? 'null' : jsonText(value);
  const json = `{"Version":1,"FirmId":${str(actor.firmId)},"UserId":${str(actor.userId)},` +
    `"CertificationId":${str(request.certificationId)},"SourceDigest":${str(request.sourceDigest)},` +
    `"ExpectedRevision":${request.expectedRevision.toString()},"Decision":${str(decision)},` +
    `"EvidenceReference":${str(reference)},"Reason":${str(reason)}}`;
  return createHash('sha256').update(json).digest('hex');
}

const reviewInvalid = (message: string) => refusal('resource.review-invalid', message);

/** Source ReviewCertificationAsync: publishes one independent decision; an identical retry returns the same review. */
export async function reviewCertification(actor: Actor, request: ReviewCertificationRequest): Promise<string> {
  if (!(await firmAdministrator(actor))) throw denied();
  const decision = trimText(request.decision ?? '').toUpperCase();
  const reference = trimText(request.evidenceReference ?? '');
  const reason = trimText(request.reason ?? '');
  if (request.requestId === EMPTY_GUID || request.certificationId === EMPTY_GUID || request.expectedRevision < 0n ||
      request.sourceDigest?.length !== 64 || !['VERIFIED', 'REJECTED', 'REVOKED'].includes(decision) ||
      reason.length < 1 || reason.length > 4000 || reference.length > 1000 || (decision === 'VERIFIED' && reference.length === 0))
    throw reviewInvalid('An exact source, decision, reason and verification evidence are required.');
  const digest = certificationRequestDigest(actor, request, decision, reference, reason);
  return db.$transaction(async (tx: Tx) => {
    // Serialize review heads and retries with staffing and role publication before reading the exact source.
    await lockFirm(tx, actor.firmId);
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
    if (locked.length === 0) throw denied();
    if (!(await firmAdministrator(actor, tx))) throw denied();
    const prior = await tx.staffCertificationReview.findUnique({
      where: { firmId_requestId: { firmId: actor.firmId, requestId: request.requestId } }, select: { id: true, requestDigest: true },
    });
    if (prior) {
      if (prior.requestDigest === digest) return prior.id;
      throw refusal('idempotency.conflict', 'This request identity belongs to a different decision.');
    }
    const source = await tx.staffCertification.findFirst({ where: { firmId: actor.firmId, id: request.certificationId } });
    if (!source || source.userId === actor.userId || source.recordedByUserId === actor.userId)
      throw refusal('scope.denied', 'An independent authorized reviewer is required.');
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${source.userId}::uuid FOR UPDATE`;
    if (!(await firmStaff(tx, actor.firmId, source.userId, decision === 'VERIFIED')))
      throw refusal('scope.denied', 'Current staff identity is required.');
    const head = await tx.staffCertificationReview.aggregate({
      where: { firmId: actor.firmId, certificationId: source.id }, _max: { revision: true },
    });
    const revision = head._max.revision ?? 0n;
    if (revision !== request.expectedRevision || certificationSourceDigest(source) !== request.sourceDigest ||
        (decision === 'REVOKED' && revision === 0n))
      throw refusal('revision.stale', 'Reload the certification source and current review before deciding.');
    const now = new Date();
    if (source.recordedAt.getTime() === UNRECORDED_CERTIFICATION_AT || source.recordedAt > now ||
        (decision === 'VERIFIED' && source.expiresOn !== null && dayOf(source.expiresOn) < dayOf(now)))
      throw reviewInvalid('Future, missing or expired source evidence cannot be verified.');
    const review = await tx.staffCertificationReview.create({
      data: {
        id: uuidv7(), firmId: actor.firmId, certificationId: source.id, revision: revision + 1n, requestId: request.requestId,
        requestDigest: digest, subjectUserId: source.userId, sourceName: source.name, sourceIssuer: source.issuer,
        sourceExpiresOn: source.expiresOn, sourceRecordedAt: source.recordedAt, sourceRecordedByUserId: source.recordedByUserId,
        sourceDigest: request.sourceDigest, decision, reviewedByUserId: actor.userId, reviewedAt: now, evidenceReference: reference,
        reason,
      },
    });
    return review.id;
  });
}
