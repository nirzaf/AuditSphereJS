import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { roleCapabilityAllowed } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import type { UiError } from '../../platform/ui-errors.js';
import { MANAGEMENT_ROLES, WORK_ROLES } from './engagement-authority.js';

type Tx = Prisma.TransactionClient;
type Pair = { clientId: string; engagementId: string };
type Grant = { clientId: string | null; engagementId: string | null };
const MAX_GRANTS = 1000;
const reaches = (g: Grant, pair: Pair) => (g.clientId === null || g.clientId === pair.clientId) &&
  (g.engagementId === null || g.engagementId === pair.engagementId);
/** The authorized engagements include exactly this one. */
export const covers = (engagements: readonly Pair[], pair: Pair) =>
  engagements.some(e => e.clientId === pair.clientId && e.engagementId === pair.engagementId);

/** D-P46 work authority, not a portfolio read or a generic staff session.
 * Scoped engagement grants require the exact firm/client/engagement tuple. `work` and `management` list the engagements
 * the actor is assigned to and holds the authority on: a firm- or client-wide grant reaches no other engagement (R23-D08).
 * `broad` keeps those wide work grants only to tell an empty queue from a refused one. */
export async function workAuthority(tx: Tx, actor: StaffSessionActor, at: Date, unsupported: () => UiError) {
  if (!actor.staff) return null;
  const [identity, assignments, grants] = await Promise.all([
    tx.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
    tx.membership.findMany({ where: { firmId: actor.firmId, userId: actor.userId },
      select: { clientId: true, engagementId: true, role: true }, orderBy: { engagementId: 'asc' } }),
    tx.roleGrant.findMany({
      where: { firmId: actor.firmId, userId: actor.userId, capability: { in: ['FIELDWORK_WRITE', 'REVIEW_RESOLVE'] },
        grantedAt: { lte: at }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
      select: { id: true, clientId: true, engagementId: true, capability: true, grantedAt: true, expiresAt: true },
      orderBy: { id: 'asc' }, take: MAX_GRANTS + 1,
    }),
  ]);
  if (!identity?.active || !WORK_ROLES.includes(identity.role) ||
      !roleCapabilityAllowed(identity.role, 'FIELDWORK_WRITE', identity.role)) return null;
  if (grants.length > MAX_GRANTS) throw unsupported();
  const exact = grants.filter(g => g.engagementId === null || g.clientId !== null);
  const workGrants = exact.filter(g => g.capability === 'FIELDWORK_WRITE');
  if (!workGrants.length) return null;
  const managementGrants = MANAGEMENT_ROLES.includes(identity.role) &&
    roleCapabilityAllowed(identity.role, 'REVIEW_RESOLVE', identity.role) ? exact.filter(g => g.capability === 'REVIEW_RESOLVE') : [];
  const assigned = (capability: 'FIELDWORK_WRITE' | 'REVIEW_RESOLVE', held: Grant[]): Pair[] => assignments
    .filter(a => roleCapabilityAllowed(a.role, capability, identity.role) && held.some(g => reaches(g, a)))
    .map(({ clientId, engagementId }) => ({ clientId, engagementId }));
  const wide = workGrants.filter(g => g.engagementId === null);
  const stamp = createHash('sha256').update(JSON.stringify([
    actor.firmId, actor.userId, actor.generation, identity.role, workGrants, managementGrants, assignments,
  ])).digest('hex');
  const ends = [...workGrants, ...managementGrants].flatMap(g => g.expiresAt ? [g.expiresAt.getTime()] : []);
  return {
    work: assigned('FIELDWORK_WRITE', workGrants), management: assigned('REVIEW_RESOLVE', managementGrants),
    broad: { firmWide: wide.some(g => g.clientId === null), clientIds: wide.flatMap(g => g.clientId ? [g.clientId] : []) },
    stamp, expiresAt: ends.length ? Math.min(...ends) : Infinity,
  };
}

export type Authority = NonNullable<Awaited<ReturnType<typeof workAuthority>>>;
