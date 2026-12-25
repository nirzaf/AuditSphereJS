import { menuEntries } from '../../platform/menu-hint.js';
import { accountingPreparationScope } from '../fieldwork/public.js';
import { portalIntentView } from './activation-evidence.js';
import { canReviewActivation } from '../governance/public.js';
import { overduePriorFees } from '../practice/public.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { canPrepareClient, readableUiScope, uiDate, uiEngagementStatus, uiProfessionalWorkBlocked, uiServiceRoute } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { AUDIT, servicePairs } from '../../platform/team-separation.js';
import { clientArchiveHistory } from './client-archive-ui.js';

/**
 * Client workspace read for the ported AuditSphere UI (source: WorkspaceQuery.Client.cs).
 *
 * Differences from the source, recorded in docs/parity C04:
 * - A client opens through a readable engagement in it or client preparation (platform/ui-scope.ts); the source
 *   also accepted client-scoped role grants on their own.
 * - Portal access is checked against scoped portal memberships. The safety generation is
 *   Client.inputGeneration; the lifecycle revision and last archive time come from the client's
 *   archive history (client-archive-ui.ts), and the archive state follows Client.status.
 * - canManageContacts, canManageArchive and canCreateEngagement follow the client preparation scope
 *   that their commands require. The same people see the open engagements that still wait for their first
 *   approver (D-P5). A contact's "primary" is the client-level primary contact (ClientContact.clientPrimary),
 *   not a document-dispatch routing primary (decision D-P6).
 */
const PAGE_SIZES = new Set([10, 25, 50]);
const pageNumber = (value: unknown): number | null => {
  if (value === undefined) return null;
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,5})$/.test(value) ? Number(value) : NaN;
};

export type ClientWorkspaceQuery = { engagementPage?: unknown; engagementPageSize?: unknown; contactPage?: unknown; contactPageSize?: unknown };

export async function clientWorkspace(actor: StaffSessionActor, clientId: string, query: ClientWorkspaceQuery) {
  const raw = [query.engagementPage, query.engagementPageSize, query.contactPage, query.contactPageSize].map(pageNumber);
  // Older UI builds call without paging and receive the original bounded window, as in the source.
  const legacy = raw.every(value => value === null);
  const [engagementPage, engagementPageSize, contactPage, contactPageSize] = legacy ? [0, 100, 0, 100] : [raw[0] ?? 0, raw[1] ?? 10, raw[2] ?? 0, raw[3] ?? 10];
  if ([engagementPage, engagementPageSize, contactPage, contactPageSize].some(Number.isNaN) || engagementPage > 10000 || contactPage > 10000 ||
      (!legacy && (!PAGE_SIZES.has(engagementPageSize) || !PAGE_SIZES.has(contactPageSize))))
    throw new UiError(400, 'request.invalid');

  const [scope, canPrepare] = await Promise.all([readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), clientId), canPrepareClient(actor, clientId)]);
  if (!scope && !canPrepare) throw new UiError(403, 'scope.denied');
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { id: true, name: true, status: true, createdAt: true, inputGeneration: true, commercialName: true, registrationNumber: true, jurisdiction: true } });
  if (!client) throw new UiError(403, 'scope.denied');
  const [contactTotal, contacts, withoutApprover, archive] = await Promise.all([
    db.clientContact.count({ where: { firmId: actor.firmId, clientId } }),
    db.clientContact.findMany({
      where: { firmId: actor.firmId, clientId },
      orderBy: [{ clientPrimary: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      skip: contactPage * contactPageSize, take: contactPageSize,
      select: { id: true, name: true, email: true, role: true, contactRole: true, clientPrimary: true },
    }),
    canPrepare ? db.engagement.findMany({
      where: { firmId: actor.firmId, clientId, state: { notIn: ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'] }, memberships: { none: { role: 'APPROVER' } } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 50,
      select: { id: true, name: true, serviceRoute: true, periodStart: true, periodEnd: true },
    }) : [],
    clientArchiveHistory(db, actor.firmId, clientId),
  ]);
  const engagements = [...scope?.engagements ?? []].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    id: client.id, name: client.name, status: client.status, commercialName: client.commercialName, registrationNumber: client.registrationNumber, jurisdiction: client.jurisdiction,
    createdAt: client.createdAt.toISOString(), isArchived: client.status === 'ARCHIVED',
    lastArchivedAt: archive.lastArchivedAt?.toISOString() ?? null, lifecycleRevision: archive.revision.toString(),
    safetyGeneration: client.inputGeneration.toString(), canManageContacts: canPrepare, canManageArchive: canPrepare, canCreateEngagement: canPrepare,
    metrics: { engagements: engagements.length, workBlocked: engagements.filter(e => uiProfessionalWorkBlocked(e.state)).length, contacts: contactTotal },
    paging: { engagementPage, engagementPageSize, contactPage, contactPageSize },
    engagements: engagements.slice(engagementPage * engagementPageSize, engagementPage * engagementPageSize + engagementPageSize).map(e => ({
      id: e.id, serviceRoute: uiServiceRoute(e), status: uiEngagementStatus(e.state), periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd),
      professionalWorkBlocked: uiProfessionalWorkBlocked(e.state),
    })),
    withoutApprover: withoutApprover.map(e => ({ id: e.id, serviceRoute: uiServiceRoute(e), periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd) })),
    contacts: contacts.map(c => ({ id: c.id, name: c.name, email: c.email, role: c.contactRole ?? c.role ?? '', primary: c.clientPrimary })),
    portalIntent: await db.$transaction(tx => portalIntentView(tx, actor.firmId, clientId), {
      isolationLevel: 'RepeatableRead', timeout: 30_000,
    }),
  };
}

/**
 * Engagement workspace read (source: WorkspaceQuery.Engagement.cs). Accounting preparation remains disabled. The client profile opens whenever the engagement is readable,
 * because that is the rule the client workspace uses here.
 */
export async function engagementWorkspace(actor: StaffSessionActor, engagementId: string, query: { holdPage?: unknown; holdPageSize?: unknown }) {
  const page = pageNumber(query.holdPage), size = pageNumber(query.holdPageSize);
  const legacy = page === null && size === null;
  const holdPage = page ?? 0, holdPageSize = legacy ? 100 : size ?? 10;
  if (Number.isNaN(holdPage) || Number.isNaN(holdPageSize) || holdPage > 10000 || (!legacy && !PAGE_SIZES.has(holdPageSize)))
    throw new UiError(400, 'request.invalid');
  const scope = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date());
  const engagement = scope?.engagements.find(e => e.id === engagementId);
  if (!engagement) throw new UiError(403, 'scope.denied');
  const row = await db.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId }, select: { version: true, standardsEdition: true } });
  if (!row) throw new UiError(403, 'scope.denied');
  const where = { firmId: actor.firmId, clientId: engagement.clientId, engagementId };
  const [total, active, holds] = await db.$transaction([
    db.engagementHold.count({ where }),
    db.engagementHold.count({ where: { ...where, releasedAt: null } }),
    db.engagementHold.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: holdPage * holdPageSize, take: holdPageSize }),
  ], { isolationLevel: 'RepeatableRead' });
  const canPrepareAccounting = (await menuEntries([[['accounting'], () => accountingPreparationScope(actor, engagementId)]])).length > 0;
  const canActivate = engagement.state === 'LEAD_INGESTION' && await canReviewActivation(db, actor, engagementId, engagement.clientId);
  // R23-D03: whether this audit client also buys a service that needs an independence check.
  const servicesToAuditClient = engagement.serviceRoute === AUDIT &&
    (await servicePairs(db, { firmId: actor.firmId, clientId: engagement.clientId }, engagementId)).length > 0;
  // R23-D01: whether the client owes fees of an earlier year, or the Partner assessed such fees.
  const fees = { firmId: actor.firmId, clientId: engagement.clientId, engagementId };
  const earlierFeesUnpaid = engagement.serviceRoute === AUDIT &&
    ((await overduePriorFees(db, fees)).length > 0 || await db.overdueFeeAssessment.findFirst({ where: fees, select: { id: true } }) !== null);
  return {
    id: engagement.id, clientId: engagement.clientId, clientName: engagement.clientName,
    serviceRoute: uiServiceRoute(engagement), serviceProfileId: engagement.serviceProfileId ?? '',
    // The rendered route can be a legacy display name, which is not evidence of service applicability.
    financialAuditWorkflowApplies: engagement.serviceRoute === null ? null : engagement.serviceRoute === AUDIT,
    standardsEdition: row.standardsEdition, servicesToAuditClient, earlierFeesUnpaid,
    status: uiEngagementStatus(engagement.state), periodStart: uiDate(engagement.periodStart), periodEnd: uiDate(engagement.periodEnd),
    createdAt: engagement.createdAt.toISOString(), generation: String(row.version),
    professionalWorkBlocked: uiProfessionalWorkBlocked(engagement.state),
    canActivate, canViewClientProfile: true, canPrepareAccounting,
    holdMetrics: { total, active, released: total - active }, paging: { holdPage, holdPageSize },
    holds: holds.map(hold => ({ id: hold.id, kind: hold.kind, reason: hold.reason, released: hold.releasedAt !== null,
      createdAt: hold.createdAt.toISOString(), releasedAt: hold.releasedAt?.toISOString() ?? null })),
  };
}
