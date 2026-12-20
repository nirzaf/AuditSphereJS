import { planningCapability, type Scope } from '../../platform/authorization.js';
import type { TransactionClient } from '../../platform/unit-of-work.js';
import { partnerAssignmentAt } from './partner-authority.js';
import type { planningTeam } from './planning-team.js';

type Team = Awaited<ReturnType<typeof planningTeam>>['team'];

// Significant risks are Red. The active engagement Partner reviews the response.
// An earlier clearance is evidence of a completed decision, not current authority.
export async function reviewPartner(tx: TransactionClient, scope: Scope, team: Team) {
  const partners = team.filter(p => p.level === 'ENGAGEMENT_PARTNER' && p.authorizationRole === 'APPROVER');
  const partner = partners[0];
  if (partners.length !== 1 || !partner) return null;
  const at = new Date();
  const assignment = await partnerAssignmentAt(tx, scope, partner.userId, at);
  if (!assignment || !await planningCapability(tx, partner.userId, 'RISK_PARTNER_CLEAR', scope, at)) return null;
  return { userId: partner.userId, assignmentId: assignment.id, name: partner.name };
}

export function independentReviewer(partner: Awaited<ReturnType<typeof reviewPartner>>, assessedBy: string, ownerId?: string) {
  return partner && ownerId && partner.userId !== ownerId && partner.userId !== assessedBy ? partner : null;
}
