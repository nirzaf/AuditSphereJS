import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { partnerAssignmentAt } from './partner-authority.js';

/** Reuse only a clearance independently authorized for this exact assessment. */
export async function validRiskClearance(tx: Prisma.TransactionClient, scope: Scope, assessment: {
  assessedBy: string; clearances: Array<{ id: string; partnerId: string; note: string; clearedAt: Date }>;
}) {
  const clearance = assessment.clearances.find(c => c.partnerId !== assessment.assessedBy && c.note.trim());
  if (!clearance) return null;
  const { firmId, clientId, engagementId } = scope;
  const grant = await tx.roleGrant.findFirst({ where: { userId: clearance.partnerId, firmId,
    capability: 'RISK_PARTNER_CLEAR', grantedAt: { lte: clearance.clearedAt },
    OR: [{ clientId: null, engagementId: null }, { clientId, engagementId: null }, { clientId, engagementId }],
    AND: [{ OR: [{ revokedAt: null }, { revokedAt: { gte: clearance.clearedAt } }] },
      { OR: [{ expiresAt: null }, { expiresAt: { gt: clearance.clearedAt } }] }] }, select: { id: true } });
  return grant && await partnerAssignmentAt(tx, scope, clearance.partnerId, clearance.clearedAt) ? clearance : null;
}
