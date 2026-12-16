import { staffRoles } from '@auditsphere/contracts';
import type { Prisma } from '../../generated/prisma/client.js';
import { activeGrants, roleCapabilityAllowed } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { WORK_ROLES } from '../practice/public.js';

type Tx = Prisma.TransactionClient;
const scopeDenied = () => new UiError(403, 'scope.denied', 'Progress unavailable.');
export const progressUnsupported = () => new UiError(409, 'progress.evidence-unsupported',
  'Progress requires supported task and lifecycle evidence. No percentage is available.');

/** Apply both grants and the current membership ceiling before counting, paging or reading any workload. */
export async function visibleProgressRows(tx: Tx, actor: StaffSessionActor, clientId?: string, view: 'page' | 'grouped' = 'page') {
  const { userId, firmId } = actor;
  const at = new Date();
  const [identity, readGrants, workGrants] = await Promise.all([
    tx.user.findUnique({ where: { id: userId }, select: { role: true, active: true } }),
    activeGrants(tx, userId, 'ENGAGEMENT_READ', at),
    activeGrants(tx, userId, 'FIELDWORK_WRITE', at),
  ]);
  if (!actor.staff || !identity?.active || !WORK_ROLES.includes(identity.role) ||
      !roleCapabilityAllowed(identity.role, 'FIELDWORK_WRITE', identity.role)) throw scopeDenied();
  const roles = staffRoles.filter(role => roleCapabilityAllowed(role, 'ENGAGEMENT_READ', identity.role));
  const covers = (grants: typeof readGrants): Prisma.EngagementWhereInput => {
    const local = grants.filter(grant => grant.firmId === firmId);
    if (local.some(grant => grant.clientId === null && grant.engagementId === null)) return {};
    const clientIds = new Set<string>();
    const engagementIds: string[] = [];
    for (const grant of local) {
      if (grant.clientId && !grant.engagementId) clientIds.add(grant.clientId);
      if (grant.clientId && grant.engagementId) engagementIds.push(grant.engagementId);
    }
    return { OR: [{ clientId: { in: [...clientIds] } }, { id: { in: engagementIds } }] };
  };
  // The compound grant and membership FKs anchor client and engagement IDs to this firm.
  const rows = await tx.engagement.findMany({
    where: { firmId, ...(clientId ? { clientId } : {}), memberships: { some: { userId, firmId, role: { in: roles } } },
      AND: [covers(readGrants), covers(workGrants)] },
    orderBy: [{ periodEnd: 'desc' }, { id: 'asc' }], take: 101,
    select: { id: true, clientId: true, serviceRoute: true, periodStart: true, periodEnd: true, state: true,
      client: { select: { name: true, legalName: true, status: true } } },
  });
  if (!rows.length) throw scopeDenied();
  if (rows.length > 100) throw progressUnsupported();
  if (view === 'page') requireProgressSupport(rows);
  return rows;
}

export function requireProgressSupport(rows: Awaited<ReturnType<typeof visibleProgressRows>>) {
  if (rows.some(row => row.serviceRoute !== 'FinancialStatementAudit' || !row.periodStart || !row.periodEnd ||
      row.periodStart > row.periodEnd || !['LEAD_INGESTION', 'PROPOSAL_GENERATION', 'DUAL_KEY_PENDING', 'ADVANCE_BILLING',
        'PORTAL_ACTIVE_PLANNING'].includes(row.state))) throw progressUnsupported();
}

export function progressPageIndex(raw: unknown): number {
  if (raw === undefined) return 0;
  if (typeof raw !== 'string' || !/^\d{1,5}$/.test(raw) || Number(raw) > 10_000)
    throw new UiError(400, 'request.invalid', 'Choose a valid progress page.');
  return Number(raw);
}
