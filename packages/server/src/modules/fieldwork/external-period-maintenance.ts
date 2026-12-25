import { createHash } from 'node:crypto';
import { externalDraftPackagePins, visibleExternalPackageApprovalBlocker } from '../reporting/public.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { periodRecordScope } from './period-evidence.js';
import { periodMaintenanceState } from './accounting-period-maintenance.js';
import { nativeReadiness } from './native-period-readiness.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const input = (query: unknown) => { if (!z.strictObject({}).safeParse(query).success) throw new UiError(400, 'request.invalid'); };
const date = (d: Date) => d.toISOString().slice(0, 10);
const limit = 100;

async function access(tx: Tx, actor: Actor, clientId?: string) {
  if (!actor.staff) throw deny();
  await requireStaffSession(tx, actor);
  const at = new Date();
  const [readable, capable, grants] = await Promise.all([
    readableUiScope(actor, 'ENGAGEMENT_READ', at, clientId, tx),
    readableUiScope(actor, 'NATIVE_EXTERNAL_PERIOD_READ', at, clientId, tx),
    tx.roleGrant.findMany({
      where: { userId: actor.userId, firmId: actor.firmId, capability: 'NATIVE_EXTERNAL_PERIOD_READ',
        engagementId: null, revokedAt: null, grantedAt: { lte: at },
        OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
      select: { clientId: true },
    }),
  ]);
  const wide = new Set(grants.map(g => g.clientId));
  const readableSeats = new Set(readable?.engagements.map(e => e.id));
  const clients = new Set(capable?.engagements.filter(e =>
    e.clientStatus !== 'ARCHIVED' && readableSeats.has(e.id) && (wide.has(null) || wide.has(e.clientId))).map(e => e.clientId));
  if (!clients.size) throw deny();
  if (clients.size > limit) throw new UiError(409, 'gate.blocked', 'The external period scope exceeds the supported overview limit.');
  return [...clients].sort();
}

async function periods(tx: Tx, actor: Actor, clientId?: string, periodId?: string) {
  const ids = await access(tx, actor, clientId);
  // Pin the latest profile before testing external-source mode. A historical profile is not authority.
  const profiles = await tx.$queryRaw<{ clientId: string; profileId: string; revision: bigint; currency: string; sourceMode: string }[]>`
    SELECT DISTINCT ON ("clientId") "clientId", "profileId", revision, currency, "sourceMode"
      FROM "AccountingProfileRevision"
      WHERE "firmId" = ${actor.firmId}::uuid AND "clientId" = ANY(${ids}::uuid[])
      ORDER BY "clientId", revision DESC`;
  const external = profiles.filter(p => p.sourceMode === 'EXTERNAL_SOURCE');
  if (!external.length) throw deny();
  const rows = await tx.clientReportingPeriod.findMany({
    where: { firmId: actor.firmId, status: 'DRAFT', ...(periodId ? { id: periodId } : {}),
      OR: external.map(p => ({ clientId: p.clientId, currency: p.currency })), books: { none: {} } },
    orderBy: [{ endDate: 'desc' }, { startDate: 'desc' }, { id: 'asc' }], take: limit + 1,
    select: { id: true, clientId: true, periodCode: true, startDate: true, endDate: true, revision: true, currency: true,
      client: { select: { name: true, legalName: true } }, priorPeriod: { select: { periodCode: true } } },
  });
  if (rows.length > limit) throw new UiError(409, 'gate.blocked', 'The number of external periods exceeds the supported overview limit.');
  if (periodId && rows.length !== 1) throw deny();
  return { profiles: external, rows };
}

async function current<T>(read: (tx: Tx) => Promise<T>) {
  const first = await db.$transaction(read, { isolationLevel: 'RepeatableRead' });
  const confirmed = await db.$transaction(read, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(first, confirmed)) throw new UiError(409, 'revision.stale');
  return confirmed;
}

export async function externalPeriodMaintenance(actor: Actor, query: unknown) {
  input(query);
  const { rows } = await current(tx => periods(tx, actor));
  const views = rows.map(r => ({
    id: r.id, clientId: r.clientId, clientName: r.client.legalName ?? r.client.name,
    periodCode: r.periodCode, startDate: date(r.startDate), endDate: date(r.endDate), status: 'DRAFT' as const,
    revision: String(r.revision), priorPeriodCode: r.priorPeriod?.periodCode ?? null,
  }));
  const clients = [...new Map(views.map(r => [r.clientId, { id: r.clientId, name: r.clientName }])).values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { nativeExternalPeriodMaintenanceReadOnly: true, restatementsAvailable: false, restatements: null, clients, periods: views };
}

// Surface only a positive blocker from period-end no-book reconciliation records the
// actor could inspect through the existing accounting permissions. Missing/hidden
// rows, and even a retained APPROVED label, do not prove whole-period readiness.
async function hasVisibleUnapprovedReconciliation(tx: Tx, actor: Actor, clientId: string, periodId: string, endDate: Date) {
  // Use the record reader's actual authority, including the client-wide ENGAGEMENT_READ
  // requirement. An overview-only reader must not learn whether a restricted row exists.
  let visible: Awaited<ReturnType<typeof periodRecordScope>>;
  try { visible = await periodRecordScope(tx, actor, periodId); }
  catch (error) {
    if (error instanceof UiError && error.getStatus() === 403 &&
        (error.getResponse() as { code?: string }).code === 'scope.denied') return false;
    throw error;
  }
  if (visible.firmId !== actor.firmId || visible.clientId !== clientId) return false;
  const engagementIds = visible.engagements;
  return !!await tx.retainedReconciliation.findFirst({
    where: { firmId: actor.firmId, clientId, periodId, bookId: null, asOfDate: endDate,
      engagementId: { in: engagementIds }, status: { not: 'APPROVED' } },
    select: { id: true },
  });
}

async function externalReadiness(tx: Tx, actor: Actor, clientId: string, periodId: string) {
  const { profiles, rows: [period] } = await periods(tx, actor, clientId, periodId);
  if (!period) throw deny();
  const scope = { firmId: actor.firmId, clientId, periodId };
  const exactBasis = { ...scope, currency: period.currency, dataset: { ...scope, currency: period.currency, bookId: null } };
  const [sourceCount, journalCount, holdCount, packageCount, unapprovedReconciliation, packageApprovalBlocker] = await Promise.all([
    tx.periodSourceDecision.count({ where: { ...exactBasis, dataset: { ...exactBasis.dataset, importState: 'SEALED' } } }),
    tx.periodJournalCreation.count({ where: { firmId: scope.firmId, clientId, decision: exactBasis, journal: { status: { not: 'POSTED' } } } }),
    tx.engagementHold.count({ where: { firmId: scope.firmId, clientId, releasedAt: null,
      engagement: { periodStart: { lte: period.endDate }, periodEnd: { gte: period.startDate } } } }),
    // Count real retained packages through the exact scoped build, mapping and adopted source dataset;
    // even a retained package that never won final approval is a package, not evidence of readiness.
    tx.financialPackage.count({ where: { currency: period.currency, build: { firmId: scope.firmId, clientId,
      mapping: { firmId: scope.firmId, clientId, decision: exactBasis } } } }),
    hasVisibleUnapprovedReconciliation(tx, actor, clientId, periodId, period.endDate),
    visibleExternalPackageApprovalBlocker(tx, actor, clientId, periodId, period),
  ]);
  const blockers: { code: string; detail: string }[] = [];
  if (!sourceCount) blockers.push({ code: 'external-source.missing-accepted-trial-balance', detail: 'No accepted sealed no-book trial balance is recorded for this period.' });
  if (journalCount) blockers.push({ code: 'external-journals.unposted', detail: 'Unposted source-linked adjustment journals: ' + journalCount + '.' });
  if (holdCount) blockers.push({ code: 'external-period.active-hold', detail: 'An engagement overlapping this period has an active hold.' });
  if (unapprovedReconciliation) blockers.push({ code: 'reconciliations.unapproved',
    detail: 'A visible period-end reconciliation for this reporting period has not been approved.' });
  if (packageApprovalBlocker === 'returned') blockers.push({ code: 'external-packages.returned',
    detail: 'A visible current package was returned for changes or rejected. Resolve its decision and obtain the required approvals.' });
  if (packageApprovalBlocker === 'superseded') blockers.push({ code: 'external-packages.superseded-approvals',
    detail: 'An accounting review and Partner approval on a visible current package precede its renewed management approval.' });
  if (period.priorPeriod) blockers.push({ code: 'external-period.prior-period-present', detail: 'Prior-period and rollforward controls were not assessed.' });
  blockers.push({ code: 'period.additional-checks-unavailable',
    detail: 'Complete reconciliation coverage, package eligibility, risk and other close controls were not assessed here. A Partner closes and reopens a period on the page of the period.' });
  return { profiles, period, view: {
    nativeExternalPeriodMaintenanceReadOnly: true, readinessAssessmentAvailable: false,
    clientId, periodId, periodCode: period.periodCode, periodStatus: 'DRAFT' as const, revision: String(period.revision),
    canClose: false, canDecideClose: false, canReopen: false, packageCount, blockers,
  } };
}

export async function periodReadiness(actor: Actor, clientId: string, periodId: string, query: unknown) {
  input(query);
  // Preserve the existing native path, including its errors, with fallback only after a scope denial.
  try { return await nativeReadiness(actor, clientId, periodId, query); }
  catch (error) {
    if (!(error instanceof UiError) || error.getStatus() !== 403) throw error;
  }
  return (await current(tx => externalReadiness(tx, actor, clientId, periodId))).view;
}

const maintenanceQuery = z.strictObject({
  action: z.literal('ROLL_FORWARD'),
  periodId: z.uuid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000'),
});
async function readExternalRollForwardState(tx: Tx, actor: Actor, clientId: string, periodId: string) {
  const { profiles, rows: [period] } = await periods(tx, actor, clientId, periodId);
  const profile = profiles.find(p => p.clientId === clientId);
  if (!period || !profile) throw deny();
  const dateStart = date(period.startDate), dateEnd = date(period.endDate);
  const pins = await externalDraftPackagePins(tx, actor, clientId, periodId, period);
  // A proof of the blocked read, not a command token or any sign-off/close decision.
  const reviewBasis = createHash('sha256').update(JSON.stringify([
    'native-external-maintenance-state.v1', actor.firmId, actor.userId, actor.sessionId, actor.generation, clientId, periodId,
    'ROLL_FORWARD', 'DRAFT', String(period.revision), dateStart, dateEnd, profile.profileId, String(profile.revision), pins,
  ])).digest('hex');
  return { nativeExternalPeriodMaintenanceReadOnly: true, readinessAssessmentAvailable: false, clientId, periodId,
    action: 'ROLL_FORWARD', restatementId: null, reviewBasis, canProceed: false, periodStatus: 'DRAFT', revision: String(period.revision),
    blockers: ['A closed reporting period is required.'],
    packages: pins.map(({ id, calculationHash, currency }) => ({ id, calculationHash, currency })) };
}

export async function externalDraftRollForwardState(actor: Actor, clientId: string, query: unknown) {
  // A draft period keeps its read-only answer for the overview of drafts. Everything else is the state of a maintenance action.
  const target = z.object({ action: z.string(), periodId: z.uuid().optional() }).safeParse(query);
  if (target.success && (target.data.action === 'APPROVE_RESTATEMENT' || target.data.periodId && await db.clientReportingPeriod.findFirst({
    where: { id: target.data.periodId, clientId, firmId: actor.firmId, status: { not: 'DRAFT' } }, select: { id: true } })))
    return periodMaintenanceState(actor, clientId, query);
  const parsed = maintenanceQuery.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid');
  return current(tx => readExternalRollForwardState(tx, actor, clientId, parsed.data.periodId));
}
