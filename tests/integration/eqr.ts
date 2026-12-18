/**
 * Shared integration fixture: records the engagement Partner's Revision 2.3 M2-03 decision on
 * whether an engagement quality review is required, through the real completion service.
 */
import { randomUUID } from 'node:crypto';

type ServerEqr = {
  recordEqrApplicabilityDecision(actorId: string, engagementId: string, input: unknown): Promise<{ id: string; version: number }>;
};

export interface EqrApplicabilityOptions {
  readonly engagementId: string;
  /** The effective engagement Partner. */
  readonly partnerId: string;
  /** Independent reviewer when a review is required; omit to record that none is required. */
  readonly reviewerId?: string;
  readonly expectedVersion?: number;
  readonly rationale?: string;
}

export function recordEqrApplicability(server: ServerEqr, options: EqrApplicabilityOptions) {
  const required = options.reviewerId !== undefined;
  return server.recordEqrApplicabilityDecision(options.partnerId, options.engagementId, {
    required,
    rationale: options.rationale ?? (required
      ? 'Listed entity: firm policy requires an engagement quality review.'
      : 'Unlisted owner-managed entity below the firm EQR criteria.'),
    reviewerUserId: options.reviewerId ?? null,
    requestKey: randomUUID(),
    expectedVersion: options.expectedVersion ?? 0,
  });
}
