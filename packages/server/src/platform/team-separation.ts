import type { Prisma } from '../generated/prisma/client.js';
import { uiEngagementStatus } from './ui-scope.js';

/**
 * R23-D03: one person may not work on the audit of a client and on the accounts the firm prepares for it. Staff access,
 * engagement staffing, reviewer appointment and the independence gates all use these pairs.
 */
export const AUDIT = 'FinancialStatementAudit', INTERNAL_AUDIT = 'InternalAudit', ACCOUNTS = 'AccountsPreparation';
const TEAM_ROLES = ['PREPARER', 'REVIEWER', 'APPROVER'];

type Tx = Prisma.TransactionClient;
type Client = { firmId: string; clientId: string };
export type ServiceRow = { id: string; name: string; serviceRoute: string | null; state: string; periodStart: Date | null; periodEnd: Date | null };
export const serviceFields = { id: true, name: true, serviceRoute: true, state: true, periodStart: true, periodEnd: true } as const;

export const serviceStatus = (row: ServiceRow) => uiEngagementStatus(row.state);
export const serviceStarted = (row: ServiceRow) => serviceStatus(row) !== 'Draft';
const finished = (row: ServiceRow) => ['Completed', 'Closed'].includes(serviceStatus(row));
/** Both services are in progress, or they cover the same dates. A missing date cannot show that they do not. */
const together = (a: ServiceRow, b: ServiceRow) => (!finished(a) && !finished(b)) ||
  !a.periodStart || !a.periodEnd || !b.periodStart || !b.periodEnd || (a.periodStart <= b.periodEnd && b.periodStart <= a.periodEnd);

/** People who work on this engagement now: a team role with an engagement grant that is still in force. */
async function currentTeam(tx: Tx, scope: Client, engagementId: string, at: Date) {
  return (await tx.membership.findMany({
    where: { ...scope, engagementId, role: { in: TEAM_ROLES }, user: { grants: { some: { ...scope, engagementId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] } } } },
    select: { userId: true } })).map(row => row.userId);
}

/** Who prepares or has prepared the accounts. A person removed before the work started does not count. */
async function accountsTeam(tx: Tx, scope: Client, engagementId: string, at: Date) {
  const activation = await tx.engagementActivation.findFirst({ where: { ...scope, engagementId }, select: { activatedAt: true } });
  const past = activation ? await tx.engagementStaffAssignment.findMany({
    where: { ...scope, engagementId, revokedAt: { gt: activation.activatedAt } }, select: { userId: true } }) : [];
  return new Set([...await currentTeam(tx, scope, engagementId, at), ...past.map(row => row.userId)]);
}

/** People who prepare or prepared the accounts and now work on the audit. */
export async function sharedTeam(tx: Tx, scope: Client, auditId: string, accountsId: string, at = new Date()) {
  const accounts = await accountsTeam(tx, scope, accountsId, at);
  return [...new Set(await currentTeam(tx, scope, auditId, at))].filter(id => accounts.has(id));
}

/**
 * Every audit of this client with each service that is restricted beside it, seen from one of the two engagements.
 * An engagement the firm turned down is left out.
 */
export async function servicePairs(tx: Tx, scope: Client, engagementId: string) {
  const rows = await tx.engagement.findMany({ where: { ...scope, serviceRoute: { in: [AUDIT, INTERNAL_AUDIT, ACCOUNTS] }, transitions: { none: { command: 'REJECT_PROSPECT' } } }, orderBy: [{ periodStart: 'asc' }, { id: 'asc' }], select: serviceFields });
  const own = rows.find(row => row.id === engagementId);
  if (!own) return [];
  return rows.filter(row => (row.serviceRoute === AUDIT) !== (own.serviceRoute === AUDIT) && together(own, row))
    .map(row => own.serviceRoute === AUDIT ? { audit: own, service: row, other: row } : { audit: row, service: own, other: row });
}

/** True when this person works on the other side: the audit of a client whose accounts the firm prepares, or those accounts. */
export async function onSeparatedTeam(tx: Tx, scope: Client & { engagementId: string }, userId: string) {
  const client = { firmId: scope.firmId, clientId: scope.clientId }, at = new Date();
  for (const { service, other } of await servicePairs(tx, client, scope.engagementId)) {
    if (service.serviceRoute !== ACCOUNTS || !serviceStarted(other)) continue;
    const team = other === service ? await accountsTeam(tx, client, other.id, at) : new Set(await currentTeam(tx, client, other.id, at));
    if (team.has(userId)) return true;
  }
  return false;
}
