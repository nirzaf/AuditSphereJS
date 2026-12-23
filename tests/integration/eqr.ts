/**
 * Shared integration fixture: a separate quality partner records the client's public-interest marker and the
 * Revision 2.3 M2-03 / R23-D09 decision on whether an engagement quality review is required, through the real
 * services.
 */
import { randomUUID } from 'node:crypto';
import type * as Server from '@auditsphere/server';

type ServerEqr = Pick<typeof Server, 'db' | 'recordEqrApplicabilityDecision' | 'PublicInterestService'>;

export interface EqrApplicabilityOptions {
  readonly engagementId: string;
  /** The engagement Partner. They may not decide, so they only sign the quality partner's grant here. */
  readonly partnerId: string;
  /** Independent firm partner when a review is required; omit to record that none is required. */
  readonly reviewerId?: string;
  /** Firm criteria behind a required review; the high-risk first year when omitted. */
  readonly criteria?: readonly string[];
  readonly reviewerBasis?: 'FIRM_PARTNER' | 'EXTERNAL_REGISTERED_AUDITOR';
  readonly expectedVersion?: number;
  readonly rationale?: string;
}

/** The firm's quality partner: firm-wide authority to decide, and no membership in any engagement. */
export async function qualityPartner({ db }: Pick<ServerEqr, 'db'>, firmId: string, grantedBy: string): Promise<string> {
  const email = `quality-partner-${firmId}@fixture.test`;
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return existing.id;
  const { id } = await db.user.create({ data: { email, displayName: 'Quality Partner', role: 'APPROVER' }, select: { id: true } });
  await db.roleGrant.create({ data: { userId: id, capability: 'EQR_DECIDE', firmId, grantedBy,
    grantedAt: new Date(Date.now() - 60_000), reason: 'Quality partner fixture' } });
  return id;
}

export async function recordEqrApplicability(server: ServerEqr, options: EqrApplicabilityOptions) {
  const required = options.reviewerId !== undefined;
  const { firmId, clientId } = await server.db.engagement.findUniqueOrThrow({ where: { id: options.engagementId }, select: { firmId: true, clientId: true } });
  const deciderId = await qualityPartner(server, firmId, options.partnerId);
  if (!await server.db.clientPublicInterestClassification.findFirst({ where: { firmId, clientId }, select: { id: true } })) {
    await new server.PublicInterestService(server.db).record({ userId: deciderId, firmId }, clientId, { publicInterest: false, category: null,
      rationale: 'Unlisted owner-managed entity.', requestKey: randomUUID(), expectedVersion: 0 });
  }
  return server.recordEqrApplicabilityDecision(deciderId, options.engagementId, {
    required,
    criteria: required ? [...options.criteria ?? ['HIGH_RISK_FIRST_YEAR']] : [],
    rationale: options.rationale ?? (required
      ? 'First year of a high-risk client: firm policy requires an engagement quality review.'
      : 'Unlisted owner-managed entity that meets none of the firm criteria.'),
    reviewerUserId: options.reviewerId ?? null,
    reviewerBasis: required ? options.reviewerBasis ?? 'FIRM_PARTNER' : null,
    requestKey: randomUUID(),
    expectedVersion: options.expectedVersion ?? 0,
  });
}

/** The required review of a modified opinion: an external registered auditor is appointed and concurs with the exact report. */
export async function completeModifiedOpinionReview(server: ServerEqr & Pick<typeof Server, 'getEqrReviewBasis' | 'recordEqrDecision'>,
  options: Pick<EqrApplicabilityOptions, 'engagementId' | 'partnerId'>) {
  const reviewer = await server.db.user.create({ data: { email: `external-reviewer-${options.engagementId}@fixture.test`,
    displayName: 'External Registered Auditor', role: 'REVIEWER' }, select: { id: true } });
  const { firmId } = await server.db.engagement.findUniqueOrThrow({ where: { id: options.engagementId }, select: { firmId: true } });
  await server.db.roleGrant.create({ data: { userId: reviewer.id, capability: 'PRACTICE_READ', firmId, grantedBy: options.partnerId,
    grantedAt: new Date(Date.now() - 60_000), reason: 'External reviewer account' } });
  await recordEqrApplicability(server, { ...options, reviewerId: reviewer.id, reviewerBasis: 'EXTERNAL_REGISTERED_AUDITOR',
    criteria: ['MODIFIED_OPINION'], rationale: 'The opinion is modified: firm policy requires an engagement quality review.' });
  const basis = await server.getEqrReviewBasis(reviewer.id, options.engagementId);
  return server.recordEqrDecision(reviewer.id, options.engagementId, {
    status: 'CONCURRED', notes: 'The basis for the modification is supported by the file.', findingsDiscussed: true, requestKey: randomUUID(),
    expectedCaseRevision: basis.caseRevision, expectedFactsDigest: basis.factsDigest,
    expectedReportDeliverableId: basis.reportDeliverableId, expectedReportSha256: basis.reportSha256,
  });
}
