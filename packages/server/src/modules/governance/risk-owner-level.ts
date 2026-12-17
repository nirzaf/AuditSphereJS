import { minimumRiskOwnerRank } from './materiality.js';

export const riskStaffingRanks: Record<string, number> = { StaffAssociate: 1, SeniorAuditor: 2, AuditManager: 3, EngagementPartner: 4 };

export function riskOwnerLevel(grade?: string) {
  switch (grade) {
    case 'ENGAGEMENT_PARTNER': return 'EngagementPartner';
    case 'AUDIT_MANAGER': return 'AuditManager';
    case 'AUDIT_SUPERVISOR': case 'AUDIT_SENIOR': return 'SeniorAuditor';
    case 'AUDIT_ASSOCIATE': case 'AUDIT_JUNIOR': return 'StaffAssociate';
    default: return null;
  }
}

/** The recorded owner is usable only while their current staffing meets the band. */
export function currentRiskOwner<T extends { ownerUserId: string; assessmentId: string }>(
  assignment: T | undefined, assessment: { id: string; band: string }, team: Array<{ userId: string; level: string }>,
) {
  if (!assignment || assignment.assessmentId !== assessment.id) return null;
  if (!['GREEN', 'AMBER', 'RED'].includes(assessment.band)) return null;
  const level = riskOwnerLevel(team.find(p => p.userId === assignment.ownerUserId)?.level);
  return level && riskStaffingRanks[level]! >= minimumRiskOwnerRank(assessment.band) ? { assignment, level } : null;
}
