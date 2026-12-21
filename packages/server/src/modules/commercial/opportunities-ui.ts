import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { leadChannelName, qualifiedLeadStates, uiLeadStatus } from './leads-ui.js';
import { engagementLetterTemplates, resolveEngagementLetterTemplate } from './service-routes.js';
import { opportunityAcceptanceStanding } from './client-acceptance-ui.js';
import { cursorInstant, displayCommercialInstant } from './commercial-cursor-instant.js';

/**
 * Discovery and the lead workspace (source PracticeCrmService.CreateOpportunityAsync and
 * CommercialWorkspaceQuery.LeadAsync; POST /api/ui/leads/{id}/opportunities and GET /api/ui/leads/{id}).
 *
 * Discovery binds an opportunity to one canonical prospect client: an existing client of the firm
 * with the same legal name (or the same registration number in the same jurisdiction), or a new
 * client recorded as a PROSPECT (decision D-P8). Pricing is never taken at discovery.
 *
 * Acceptance standing comes from the client acceptance decisions on each exact opportunity (C06).
 * Each opportunity lists its latest proposal revision (proposals-ui.ts), or none before its first.
 */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const trimOrNull = (value: string | null | undefined) => (value && value.trim() ? value.trim() : null);
const text = (value: unknown) => (typeof value === 'string' ? value : value === null || value === undefined ? null : undefined);
const day = (date: Date) => date.toISOString().slice(0, 10);

function isoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || day(date) !== value ? null : date;
}
function validEmail(email: string | null): string | null {
  const value = email?.trim();
  if (!value) return null;
  const at = value.indexOf('@');
  return at > 0 && at === value.lastIndexOf('@') && at < value.length - 1 && !/\s/u.test(value) ? value : null;
}
const commercialLock = (tx: Prisma.TransactionClient, firmId: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'leads:' + firmId}, 0)) IS NULL AS locked`;

async function activeStaff(client: Prisma.TransactionClient | typeof db, userId: string) {
  const user = await client.user.findUnique({ where: { id: userId }, select: { active: true } });
  return user?.active === true;
}

/** POST /leads/{id}/opportunities: opens discovery for one supported service on a qualified lead. */
export async function createOpportunity(actor: StaffSessionActor, leadId: string, payload: unknown): Promise<{ id: string }> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new UiError(400, 'request.invalid');
  const input = payload as Record<string, unknown>;
  const requestIdRaw = input['requestId'];
  const requestId = typeof requestIdRaw === 'string' && GUID.test(requestIdRaw) && requestIdRaw !== EMPTY_GUID ? requestIdRaw.toLowerCase() : null;
  const route = text(input['serviceRoute']), scope = text(input['entityScope']), start = text(input['periodStart']), end = text(input['periodEnd']);
  const legal = text(input['prospectiveLegalName']), registrationRaw = text(input['prospectiveRegistrationNumber']), jurisdictionRaw = text(input['prospectiveJurisdiction']);
  if (!requestId || !route?.trim() || route.length > 100 || !scope?.trim() || scope.length > 10_000 || start == null || start.length !== 10 ||
      end == null || end.length !== 10 || (input['expectedFee'] ?? null) !== null || (input['currency'] ?? null) !== null ||
      !legal?.trim() || legal.length > 300 || registrationRaw === undefined || (registrationRaw?.length ?? 0) > 64 ||
      jurisdictionRaw === undefined || (jurisdictionRaw?.length ?? 0) > 100 || input['entityScopeConfirmed'] !== true) throw new UiError(400, 'request.invalid');
  const refuse = (code: string) => new UiError(code === 'scope.denied' ? 403 : 400, code);
  const serviceRoute = route.trim(), entityScope = scope.trim();
  const from = isoDate(start.trim()), to = isoDate(end.trim());
  if (!resolveEngagementLetterTemplate(serviceRoute) || !from || !to || from > to) throw refuse('crm.invalid');
  if (!(await firmCommercialAuthority(actor)) || !(await activeStaff(db, actor.userId))) throw refuse('scope.denied');

  return db.$transaction(async tx => {
    await commercialLock(tx, actor.firmId);
    if (!(await firmCommercialAuthority(actor, new Date(), tx)) || !(await activeStaff(tx, actor.userId))) throw refuse('scope.denied');
    const lead = await tx.lead.findFirst({ where: { id: leadId, firmId: actor.firmId }, select: { id: true, legalName: true, status: true, contactName: true, contactEmail: true } });
    if (!lead) throw refuse('scope.denied');
    if (!qualifiedLeadStates.includes(lead.status)) throw refuse('gate.blocked');
    const legalName = trimOrNull(legal) ?? lead.legalName.trim();
    const registration = trimOrNull(registrationRaw), jurisdiction = trimOrNull(jurisdictionRaw);
    const discoveryIdentitySha256 = createHash('sha256')
      .update(JSON.stringify({ LegalName: legalName, RegistrationNumber: registration, Jurisdiction: jurisdiction })).digest('hex');

    const prior = await tx.opportunity.findUnique({ where: { id: requestId } });
    if (prior) {
      if (prior.firmId !== actor.firmId || prior.leadId !== leadId || prior.serviceRoute !== serviceRoute || prior.entityScope !== entityScope ||
          day(prior.periodStart) !== day(from) || day(prior.periodEnd) !== day(to) || prior.expectedFee !== null || prior.currency !== null ||
          prior.entityScopeConfirmedByUserId !== actor.userId || !prior.entityScopeConfirmedAt || !prior.acceptanceClientId ||
          prior.discoveryIdentitySha256 !== discoveryIdentitySha256 || prior.probability !== null || prior.ownerUserId !== actor.userId || prior.nextAction !== null) {
        throw refuse('scope.denied');
      }
      return { id: prior.id };
    }

    // One canonical prospect: the same legal name, or the same registration in the same jurisdiction.
    const candidates = await tx.$queryRaw<{ id: string; legal: string; registrationNumber: string | null; jurisdiction: string | null }[]>`
      SELECT id, COALESCE("legalName", name) AS legal, "registrationNumber", jurisdiction FROM "Client"
       WHERE "firmId" = ${actor.firmId}::uuid
         AND (upper(COALESCE("legalName", name)) = upper(${legalName})
           OR (${registration}::text IS NOT NULL AND ${jurisdiction}::text IS NOT NULL AND "registrationNumber" IS NOT NULL AND jurisdiction IS NOT NULL
               AND upper("registrationNumber") = upper(${registration}::text) AND upper(jurisdiction) = upper(${jurisdiction}::text)))
       ORDER BY id LIMIT 2`;
    if (candidates.length > 1) throw refuse('crm.duplicate');
    const same = (left: string | null, right: string | null) => (left ?? '').toLowerCase() === (right ?? '').toLowerCase();
    const prospect = candidates[0];
    if (prospect && (!same(prospect.legal.trim(), legalName) || (registration !== null && prospect.registrationNumber !== null && !same(prospect.registrationNumber, registration)) ||
        (jurisdiction !== null && prospect.jurisdiction !== null && !same(prospect.jurisdiction, jurisdiction)))) throw refuse('crm.duplicate');
    let clientId: string;
    if (!prospect) {
      clientId = randomUUID();
      await tx.client.create({ data: { id: clientId, firmId: actor.firmId, name: legalName, legalName, registrationNumber: registration, jurisdiction, commercialStatus: 'PROSPECT' } });
    } else {
      clientId = prospect.id;
      await tx.$queryRaw`SELECT id FROM "Client" WHERE "firmId" = ${actor.firmId}::uuid AND id = ${clientId}::uuid FOR UPDATE`;
      if ((registration !== null && !same(prospect.registrationNumber, registration)) || (jurisdiction !== null && !same(prospect.jurisdiction, jurisdiction))) {
        throw refuse('crm.duplicate');
      }
    }
    // The lead's contact becomes the prospect's primary contact when it has none (D-P6: no dispatch role).
    const email = validEmail(lead.contactEmail);
    if (email && !(await tx.clientContact.findFirst({ where: { firmId: actor.firmId, clientId, clientPrimary: true, isActive: true }, select: { id: true } }))) {
      await tx.clientContact.create({
        data: { firmId: actor.firmId, clientId, name: trimOrNull(lead.contactName) ?? legalName, email, contactRole: 'Primary contact', clientPrimary: true, isActive: true, createdBy: actor.userId },
      });
    }
    const createdAt = new Date();
    await tx.opportunity.create({
      data: {
        id: requestId, firmId: actor.firmId, leadId, acceptanceClientId: clientId, discoveryIdentitySha256, serviceRoute, entityScope, periodStart: from, periodEnd: to,
        entityScopeConfirmedByUserId: actor.userId, entityScopeConfirmedAt: createdAt, ownerUserId: actor.userId, stage: 'DISCOVERY', createdAt,
      },
    });
    await tx.leadActivity.create({
      data: {
        firmId: actor.firmId, leadId, action: 'OPPORTUNITY_CREATED', occurredAt: createdAt, actorUserId: actor.userId, toState: 'DISCOVERY',
        ownerUserId: actor.userId, opportunityId: requestId, serviceRoute, clientId,
      },
    });
    return { id: requestId };
  });
}

function cursor(at: unknown, id: unknown): { at: string; id: string } | null {
  const atText = at === undefined ? null : typeof at === 'string' ? at : undefined;
  const idText = id === undefined ? null : typeof id === 'string' ? id : undefined;
  if (atText === undefined || idText === undefined || (atText === null) !== (idText === null)) throw new UiError(400, 'request.invalid');
  if (atText === null || idText === null) return null;
  const parsed = cursorInstant(atText);
  if (!GUID.test(idText) || parsed === null) throw new UiError(400, 'request.invalid');
  if (idText === EMPTY_GUID) throw new UiError(400, 'request.invalid');
  return { at: parsed, id: idText.toLowerCase() };
}

/** GET /leads/{id}: the lead, its opportunities, its activity history and its unlisted service requests. */
export async function leadWorkspace(actor: StaffSessionActor, leadId: string, query: Record<string, unknown>) {
  const history = cursor(query['historyBeforeOccurredAt'], query['historyBeforeId']);
  const opportunityCursor = cursor(query['opportunityBeforeCreatedAt'], query['opportunityBeforeId']);
  const denied = (code = 'scope.denied') => new UiError(403, code);
  if (!(await firmCommercialAuthority(actor))) throw denied();

  const view = await db.$transaction(async tx => {
    const lead = await tx.lead.findFirst({ where: { id: leadId, firmId: actor.firmId } });
    if (!lead) throw denied();
    const opportunityScope = Prisma.sql`o."firmId" = ${actor.firmId}::uuid AND o."leadId" = ${leadId}::uuid`;
    let opportunityBefore = Prisma.empty;
    if (opportunityCursor) {
      const [anchor] = await tx.$queryRaw<{ id: string }[]>`
        SELECT o.id FROM "Opportunity" o WHERE ${opportunityScope} AND o.id = ${opportunityCursor.id}::uuid AND o."createdAt" = ${opportunityCursor.at}::timestamptz`;
      if (!anchor) throw denied('crm.invalid');
      opportunityBefore = Prisma.sql`AND (o."createdAt" < ${opportunityCursor.at}::timestamptz OR
        (o."createdAt" = ${opportunityCursor.at}::timestamptz AND o.id > ${opportunityCursor.id}::uuid))`;
    }
    // Source LeadAsync: opportunity IDs ascend on an exact timestamp tie, unlike activity history.
    const opportunityRows = await tx.$queryRaw<(Prisma.OpportunityGetPayload<object> & { exactCreatedAt: string })[]>`
      SELECT o.*, to_char(o."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "exactCreatedAt"
      FROM "Opportunity" o WHERE ${opportunityScope} ${opportunityBefore} ORDER BY o."createdAt" DESC, o.id ASC LIMIT 101`;
    const historyScope = Prisma.sql`a."firmId" = ${actor.firmId}::uuid AND a."leadId" = ${leadId}::uuid`;
    let before = Prisma.empty;
    if (history) {
      const [anchor] = await tx.$queryRaw<{ id: string }[]>`
        SELECT a.id FROM "LeadActivity" a WHERE ${historyScope} AND a.id = ${history.id}::uuid AND a."occurredAt" = ${history.at}::timestamptz`;
      if (!anchor) throw denied('crm.invalid');
      before = Prisma.sql`AND (a."occurredAt", a.id) < (${history.at}::timestamptz, ${history.id}::uuid)`;
    }
    // Source LeadAsync: both history ordering fields are descending, and the same exact key must make the next request.
    const activityRows = await tx.$queryRaw<(Prisma.LeadActivityGetPayload<object> & { exactOccurredAt: string })[]>`
      SELECT a.*, to_char(a."occurredAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "exactOccurredAt"
      FROM "LeadActivity" a WHERE ${historyScope} ${before} ORDER BY a."occurredAt" DESC, a.id DESC LIMIT 201`;
    const requests = await tx.unlistedServiceRouteRequest.findMany({
      where: { firmId: actor.firmId, leadId }, orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }], take: 101, include: { decision: true },
    });
    if (requests.length > 100) throw denied('crm.service-request-limit');
    // A lead recorded outside this workbench has no creation event: its earlier history was not retained.
    const created = await tx.leadActivity.findFirst({ where: { firmId: actor.firmId, leadId, action: 'LEAD_CREATED' }, select: { id: true } });
    const activity = activityRows.slice(0, 200).reverse();
    const userIds = [...new Set([lead.ownerUserId, ...activity.flatMap(a => [a.actorUserId, a.ownerUserId]), ...requests.flatMap(r => [r.submittedByUserId, r.decision?.decidedByUserId ?? null])]
      .filter((id): id is string => id !== null))];
    // Names come only from users of the session firm, so no other firm's user is named.
    const users = await tx.user.findMany({
      where: { id: { in: userIds }, OR: [{ grants: { some: { firmId: actor.firmId } } }, { memberships: { some: { firmId: actor.firmId } } }] },
      select: { id: true, displayName: true, email: true },
    });
    const standing = await opportunityAcceptanceStanding(tx, actor.firmId, opportunityRows.slice(0, 100));
    const proposals = await tx.opportunityProposal.findMany({
      where: { firmId: actor.firmId, opportunityId: { in: opportunityRows.slice(0, 100).map(o => o.id) } },
      distinct: ['opportunityId'], orderBy: [{ opportunityId: 'asc' }, { revision: 'desc' }], select: { id: true, opportunityId: true, revision: true },
    });
    const latestProposal = new Map(proposals.map(p => [p.opportunityId, p]));
    return { lead, opportunityRows, activityRows, activity, requests, standing, latestProposal, hasGap: !created, names: new Map(users.map(u => [u.id, u.displayName ?? u.email])) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!(await firmCommercialAuthority(actor))) throw denied();

  const { lead, opportunityRows, activityRows, activity, requests, standing, latestProposal, hasGap, names } = view;
  const name = (id: string | null, missing: string) => (id && names.get(id)) || missing;
  return {
    id: lead.id, name: lead.legalName, status: uiLeadStatus(lead.status), source: leadChannelName(lead.source), ownerUserId: lead.ownerUserId,
    ownerName: name(lead.ownerUserId, 'Not assigned'), createdAt: lead.createdAt.toISOString(),
    opportunities: opportunityRows.slice(0, 100).map(o => ({
      id: o.id, serviceRoute: o.serviceRoute, entityScope: o.entityScope, stage: o.stage,
      expectedFee: o.expectedFee === null ? null : o.expectedFee.toString(), currency: o.currency,
      periodStart: day(o.periodStart), periodEnd: day(o.periodEnd),
      proposalId: latestProposal.get(o.id)?.id ?? null, revision: latestProposal.get(o.id)?.revision.toString() ?? '0', createdAt: displayCommercialInstant(o.exactCreatedAt),
      acceptanceClientId: o.acceptanceClientId, ...standing.get(o.id)!,
    })),
    history: activity.map(a => ({
      id: a.id, action: a.action, occurredAt: displayCommercialInstant(a.exactOccurredAt), actorName: name(a.actorUserId, 'Actor unavailable'), actorUserId: a.actorUserId,
      isBackfill: false, fromState: a.fromState, toState: a.toState, sourceChannel: a.sourceChannel,
      ownerName: a.ownerUserId ? name(a.ownerUserId, 'Owner unavailable') : null, ownerUserId: a.ownerUserId, serviceRoute: a.serviceRoute,
      opportunityId: a.opportunityId, proposalId: a.proposalId, proposalRevision: a.proposalRevision === null ? null : a.proposalRevision.toString(), clientId: a.clientId,
    })),
    historyHasMore: activityRows.length > 200,
    hasLegacyHistoryGap: hasGap,
    opportunitiesHasMore: opportunityRows.length > 100,
    serviceRoutes: engagementLetterTemplates.map(r => ({ id: r.id, serviceRoute: r.serviceRoute, heading: r.heading, entityScopeTemplate: r.entityScopeTemplate })),
    unlistedServiceRequests: requests.map(r => ({
      id: r.id, requestId: r.requestId, requestedServiceName: r.requestedServiceName, serviceSummary: r.serviceSummary, prospectiveLegalName: r.prospectiveLegalName,
      prospectiveRegistrationNumber: r.prospectiveRegistrationNumber, prospectiveJurisdiction: r.prospectiveJurisdiction, entityScope: r.entityScope,
      periodStart: day(r.periodStart), periodEnd: day(r.periodEnd),
      status: r.decision?.decision === 'APPROVE_FOR_PROFILE' ? 'APPROVED_PENDING_PROFILE' : r.decision?.decision === 'REJECT' ? 'REJECTED' : 'SUBMITTED',
      submittedByUserId: r.submittedByUserId, submittedBy: name(r.submittedByUserId, 'User unavailable'), submittedAt: r.submittedAt.toISOString(),
      reviewRationale: r.decision?.rationale ?? null, decisionRequestId: r.decision?.requestId ?? null,
      decidedBy: r.decision ? name(r.decision.decidedByUserId, 'User unavailable') : null, decidedAt: r.decision?.decidedAt.toISOString() ?? null,
    })),
    // Only the approver role holds firm-wide commercial authority here, so whoever can open the lead can review.
    canReviewUnlistedServices: true,
  };
}
