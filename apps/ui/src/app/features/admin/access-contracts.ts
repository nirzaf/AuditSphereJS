import { arr, bool, guid, instant, nat, nullable, obj, oneOf, sha256, text } from '../../core/decode';
export const accessLine = obj({ grantId: guid, role: text, scopeKind: oneOf('FIRM_WIDE', 'CLIENT', 'ENGAGEMENT', 'GROUP'), clientId: nullable(guid), engagementId: nullable(guid),
  groupId: nullable(guid), grantedAt: instant, expiresAt: nullable(instant), groupGrant: bool });
export const accessUser = obj({ userId: guid, displayName: text, microsoftIdentity: text, tenantId: text, objectId: text, accountType: text,
  directoryStatus: text, auditSphereStatus: text, access: arr(accessLine, 500), invitationId: nullable(guid), invitationStatus: text, lastMicrosoftVerification: nullable(instant),
  lastAuditSphereAccess: nullable(instant), createdBy: text, createdDate: instant });
const scope = obj({ id: guid, name: text, parentId: nullable(guid) });
export const accessGrantEvidence = obj({ grantId: guid, at: instant, action: text, priorRole: text, newRole: text, reason: nullable(text), actor: text, source: text });
export const grantReview = obj({ assessedAt: instant, clients: arr(obj({ clientId: guid, holders: nat, scheduledHolders: nullable(nat), staffMemberships: nullable(nat), unrevokedPortalMemberships: nullable(nat) }), 2000) });
export const engagementScope = obj({ id: guid, name: text, parentId: nullable(guid), staffMemberships: nullable(nat), unrevokedPortalMemberships: nullable(nat) });
export function membershipReview(engagements: ReturnType<typeof engagementScope>[], clientId: string, total: number | null,
  field: 'staffMemberships' | 'unrevokedPortalMemberships') {
  if (total === null) return null;
  const rows = engagements.filter(e => e.parentId === clientId);
  if (rows.some(e => e[field] === null) || new Set(rows.map(e => e.id)).size !== rows.length ||
      rows.reduce((count, e) => count + (e[field] ?? 0), 0) !== total) return null;
  return rows.filter(e => e[field]);
}
export const accessWorkspace = obj({
  offboarding: (value, path) => value === undefined ? null : grantReview(value, path),
  users: arr(accessUser, 2000), disabledOrRevoked: arr(accessUser, 2000),
  operations: arr(obj({ id: guid, kind: text, state: text, target: text, reason: text, resultObjectId: nullable(text), correlationId: nullable(text), resultCode: nullable(text),
    reconciliation: nullable(text), requestedBy: text, createdAt: instant, updatedAt: instant }), 200),
  groups: arr(obj({ id: guid, displayName: text, groupObjectId: text, purpose: text, approvedAt: instant, approvedBy: text }), 2000),
  history: arr(obj({ at: instant, operation: text, target: text, change: text, reason: text, actor: text, result: text, microsoftOperation: nullable(text) }), 600),
  grantHistory: arr(accessGrantEvidence, 4000),
  clients: arr(scope, 2000), engagements: arr(engagementScope, 5000), clientGroups: arr(scope, 2000) });
export const copyableInvitation = obj({ id: guid, recipientEmail: text, destinationPath: text, deliveryState: text, link: text });
export const invitationAssignment = obj({ userId: guid, roleGrantId: guid, invitationId: guid, destinationPath: text, deliveryState: text });
export const roleReview = obj({ review: obj({ userId: guid, userKind: text, currentAccess: arr(accessLine, 500), proposed: accessLine,
  addedCapabilities: arr(text, 100), removedCapabilities: arr(text, 100), scopeExpansion: bool, scopeReduction: bool,
  independenceImpact: arr(text, 100), warnings: arr(text, 100), blockingReasons: arr(text, 100) }), digest: sha256 });
