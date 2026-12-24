import { isAuditManagerAt } from '../practice/public.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { planningCapability, type Scope } from '../../platform/authorization.js';

/** A firm grade alone does not assign a Partner to this engagement. */
export async function partnerAssignmentAt(tx: Prisma.TransactionClient, scope: Scope, userId: string, at: Date) {
  const day = new Date(at.toISOString().slice(0, 10));
  const [grades, assignments] = await Promise.all([
    tx.practiceStaffGradeAssignment.findMany({ where: { firmId: scope.firmId, userId,
      effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: day } }] }, select: { grade: true } }),
    tx.engagementStaffAssignment.findMany({ where: { ...scope, userId, staffingLevel: 'ENGAGEMENT_PARTNER',
      membershipRole: 'APPROVER', assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] }, select: { id: true } }),
  ]);
  return grades.length === 1 && grades[0]?.grade === 'ENGAGEMENT_PARTNER' && assignments.length === 1 ? assignments[0]! : null;
}

export async function isPlanningReviewer(tx: Prisma.TransactionClient, scope: Scope, userId: string) {
  const at = new Date();
  if (!await planningCapability(tx, userId, 'LIFECYCLE_COMMAND', scope, at)) return false;
  const member = await tx.membership.findFirst({ where: { ...scope, userId }, select: { role: true } });
  if (member?.role === 'APPROVER' && await partnerAssignmentAt(tx, scope, userId, at)) return true;
  if (member?.role === 'REVIEWER' && await isAuditManagerAt(tx, scope.firmId, userId, at) &&
    await tx.engagementStaffAssignment.findFirst({ where: { ...scope, userId, membershipRole: 'REVIEWER',
      staffingLevel: 'AUDIT_MANAGER', assignedAt: { lte: at }, OR: [{ revokedAt: null }, { revokedAt: { gt: at } }] },
      select: { id: true } })) return true;
  return false;
}

/**
 * R23-D09: the quality partner is an active partner-level identity with a current firm-wide EQR_DECIDE grant.
 * The grant covers every engagement of the firm, so no engagement membership is needed.
 */
export async function isQualityPartner(tx: Pick<Prisma.TransactionClient, 'roleGrant'>, firmId: string, userId: string, at = new Date()) {
  return await qualityPartnerUntil(tx, firmId, userId, at) !== null;
}

/** When that authority ends in epoch milliseconds, Infinity without an end date, or null for anyone else. */
export async function qualityPartnerUntil(tx: Pick<Prisma.TransactionClient, 'roleGrant'>, firmId: string, userId: string, at = new Date()) {
  const grants = await tx.roleGrant.findMany({ where: { firmId, userId, capability: 'EQR_DECIDE', clientId: null, engagementId: null,
    grantedAt: { lte: at }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }],
    user: { active: true, role: 'APPROVER' } }, select: { expiresAt: true } });
  return grants.length ? Math.max(...grants.map(row => row.expiresAt?.getTime() ?? Infinity)) : null;
}

/** When the final package first left the firm. Null until then. */
export async function finalPackageReleasedAt(tx: Prisma.TransactionClient, engagementId: string) {
  return (await tx.engagementTransition.findFirst({ where: { engagementId, command: 'RELEASE_FINAL_PACKAGE' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { createdAt: true } }))?.createdAt ?? null;
}

/**
 * When the Engagement Partner first authorized the signed report with its statements for delivery (R23-D01). Null until
 * then, and while a withdrawn report has not been authorized again.
 */
export async function statementsReleasedAt(tx: Prisma.TransactionClient, engagementId: string) {
  const last = await tx.engagementTransition.findFirst({ where: { engagementId, OR: [{ command: 'AUTHORIZE_FINAL_REPORT' },
    { command: 'RETURN_FOR_REWORK', fromState: 'DELIVERABLE_RELEASE' }] }, orderBy: { version: 'desc' }, select: { command: true } });
  if (last?.command !== 'AUTHORIZE_FINAL_REPORT') return null;
  return (await tx.engagementTransition.findFirst({ where: { engagementId, command: 'AUTHORIZE_FINAL_REPORT' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { createdAt: true } }))?.createdAt ?? null;
}
