import { z } from 'zod';
import type { ClientOffboardingRecord } from '../../generated/prisma/client.js';

// V1 archives carry the acknowledgement keys but omit the detailed readiness snapshot.
// Access is reviewed separately and cannot be acknowledged by a commercial reviewer.
export const acknowledgedActions = z.array(z.enum([
  'OPEN_ENGAGEMENTS', 'OPEN_TASKS', 'OPEN_PBC_REQUESTS', 'OUTSTANDING_INVOICES',
  'UNPOSTED_INVOICES', 'UNAPPLIED_RECEIPTS', 'APPROVED_UNBILLED_TIME', 'FEE_MILESTONES',
  'FEE_RECONCILIATION', 'UNVERIFIED_ARCHIVES', 'UNRELEASED_LEGAL_HOLDS',
])).refine(items => new Set(items).size === items.length);

const state = z.enum(['ACTION_REQUIRED', 'NO_FINDINGS', 'UNKNOWN']);
export type State = z.infer<typeof state>;
export const findingState = (count: number | null): State => count === null ? 'UNKNOWN' : count > 0 ? 'ACTION_REQUIRED' : 'NO_FINDINGS';
export const aggregate = (entries: { state: State }[]): State => entries.some(e => e.state === 'ACTION_REQUIRED') ? 'ACTION_REQUIRED'
  : entries.some(e => e.state === 'UNKNOWN') ? 'UNKNOWN' : 'NO_FINDINGS';

// Revision zero predates event history. A first RESTORED event proves a legacy archive.
export function matchesReviewHistory(review: { archiveRevision: string; isArchived: boolean },
  event: { eventKind: string } | undefined | null, currentStatus?: string) {
  if (review.archiveRevision === '0') {
    if (!event && !currentStatus) return false;
    return review.isArchived === (event ? event.eventKind === 'RESTORED' : currentStatus === 'ARCHIVED');
  }
  return event?.eventKind === (review.isArchived ? 'ARCHIVED' : 'RESTORED');
}

const sectionItems = {
  WORK: ['OPEN_ENGAGEMENTS', 'OPEN_TASKS', 'OPEN_PBC_REQUESTS'],
  FINANCE: ['OUTSTANDING_INVOICES', 'UNPOSTED_INVOICES', 'UNAPPLIED_RECEIPTS', 'APPROVED_UNBILLED_TIME'],
  FEE_MILESTONES: ['FEE_MILESTONES', 'FEE_RECONCILIATION'],
  ACCESS: ['ACTIVE_GRANTS', 'EXTERNAL_ACCESS'],
  RETENTION: ['UNVERIFIED_ARCHIVES', 'UNRELEASED_LEGAL_HOLDS'],
};

const retainedReview = z.object({
  clientId: z.string(), readinessDigest: z.string(), isArchived: z.boolean(),
  archiveRevision: z.string().regex(/^(0|[1-9]\d{0,18})$/), overallState: state,
  sections: z.array(z.object({
    key: z.enum(Object.keys(sectionItems) as (keyof typeof sectionItems)[]), state, items: z.array(z.object({ key: z.string(), state, count: z.int().nonnegative().nullable() })).min(1),
  })).length(Object.keys(sectionItems).length),
});

export function reviewedEvidence(record: Pick<ClientOffboardingRecord,
  'clientId' | 'readinessDigest' | 'readinessSnapshot' | 'acknowledgedActionItems' | 'status'>) {
  const view = retainedReview.safeParse(record.readinessSnapshot);
  const actions = acknowledgedActions.safeParse(record.acknowledgedActionItems);
  if (!view.success || !actions.success || record.status !== 'BLOCKED_DECISION' ||
      view.data.clientId !== record.clientId || view.data.readinessDigest !== record.readinessDigest) return null;
  if (new Set(view.data.sections.map(section => section.key)).size !== view.data.sections.length) return null;
  for (const section of view.data.sections) {
    const keys = sectionItems[section.key];
    // A fee review may contain milestones, reconciliation findings, or both.
    if (section.key !== 'FEE_MILESTONES' && section.items.length !== keys.length) return null;
    if (section.items.some(item => !keys.includes(item.key))) return null;
    // Neither staff administration nor tenant access is attested by commercial closeout.
    if (section.key === 'ACCESS' && section.items.some(item => item.count !== null)) return null;
  }
  if (aggregate(view.data.sections) !== view.data.overallState || view.data.sections.some(section =>
    aggregate(section.items) !== section.state || section.items.some(item => findingState(item.count) !== item.state))) return null;
  const items = view.data.sections.flatMap(section => section.items);
  const byKey = new Map(items.map(item => [item.key, item]));
  if (byKey.size !== items.length || actions.data.some(key => byKey.get(key)?.state !== 'ACTION_REQUIRED')) return null;
  return view.data;
}
