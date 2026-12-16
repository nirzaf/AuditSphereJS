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
export const covers = (g: Grant, pair: Pair) => (g.clientId === null || g.clientId === pair.clientId) &&
  (g.engagementId === null || g.engagementId === pair.engagementId);

/** D-P46 work authority, not a portfolio read or a generic staff session.
 * Scoped engagement grants require the exact firm/client/engagement tuple. */
export async function workAuthority(tx: Tx, actor: StaffSessionActor, at: Date, unsupported: () => UiError) {
  if (!actor.staff) return null;
  const [identity, grants] = await Promise.all([
    tx.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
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
  const work = exact.filter(g => g.capability === 'FIELDWORK_WRITE');
  if (!work.length) return null;
  const management = MANAGEMENT_ROLES.includes(identity.role) &&
    roleCapabilityAllowed(identity.role, 'REVIEW_RESOLVE', identity.role) ? exact.filter(g => g.capability === 'REVIEW_RESOLVE') : [];
  const stamp = createHash('sha256').update(JSON.stringify([
    actor.firmId, actor.userId, actor.generation, identity.role, work, management,
  ])).digest('hex');
  const ends = [...work, ...management].flatMap(g => g.expiresAt ? [g.expiresAt.getTime()] : []);
  return { work, management, stamp, expiresAt: ends.length ? Math.min(...ends) : Infinity };
}

export type Authority = NonNullable<Awaited<ReturnType<typeof workAuthority>>>;

/** Scope the candidate population in SQL, including off-page rows, before any
 * retained-state checks, upper bounds, timeline reads or task totals. */
export function engagementScope(work: readonly Grant[]): Prisma.EngagementWhereInput {
  if (work.some(g => !g.clientId && !g.engagementId)) return {};
  const clients = work.flatMap(g => g.clientId && !g.engagementId ? [g.clientId] : []);
  const pairs = work.flatMap(g => g.clientId && g.engagementId ? [{ clientId: g.clientId, id: g.engagementId }] : []);
  return { OR: [{ clientId: { in: clients } }, ...pairs] };
}
