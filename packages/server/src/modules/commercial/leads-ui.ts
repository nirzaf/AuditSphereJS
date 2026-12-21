import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

/**
 * Lead workbench for the ported UI (source PracticeLeadQuery and PracticeCrmService lead commands;
 * /api/ui/leads, POST /api/ui/leads and /api/ui/leads/{id}/qualify).
 *
 * Leads belong to the firm, so authority is firm-wide commercial authority. The UI's lifecycle is
 * NEW, QUALIFIED, UNQUALIFIED and LOST. Leads recorded through the v1 API keep their own states,
 * shown here as their UI equivalents (D-P7): PROFILED as NEW, PROPOSAL_ENTRY and CONVERTED as
 * QUALIFIED, REJECTED as UNQUALIFIED. Channels are stored as the v1 codes and shown as the source's
 * names. Every create and qualification appends a LeadActivity row.
 */
export const uiLeadStatus = (stored: string) => uiStatus(stored);
export const leadChannelName = (code: string) => channelName(code);
export const qualifiedLeadStates: readonly string[] = ['QUALIFIED', 'PROPOSAL_ENTRY', 'CONVERTED'];
export const leadStatuses = ['NEW', 'QUALIFIED', 'UNQUALIFIED', 'LOST'] as const;
type LeadStatus = typeof leadStatuses[number];
const storedStatuses: Record<LeadStatus, string[]> = {
  NEW: ['NEW', 'PROFILED'], QUALIFIED: ['QUALIFIED', 'PROPOSAL_ENTRY', 'CONVERTED'], UNQUALIFIED: ['UNQUALIFIED', 'REJECTED'], LOST: ['LOST'],
};
const uiStatus = (stored: string): string =>
  (Object.keys(storedStatuses) as LeadStatus[]).find(status => storedStatuses[status].includes(stored)) ?? stored;

export const leadChannels = ['Phone', 'WhatsApp', 'Email', 'Web Form', 'Referral', 'In-person'] as const;
const channelCodes: Record<string, string> = {
  Phone: 'PHONE', WhatsApp: 'WHATSAPP', Email: 'EMAIL', 'Web Form': 'WEB', Referral: 'REFERRAL', 'In-person': 'IN_PERSON',
};
const channelName = (code: string) => Object.keys(channelCodes).find(name => channelCodes[name] === code) ?? code;

export type PracticeLeadListItem = {
  id: string; name: string; source: string; primaryContactName: string | null; primaryContactEmail: string | null; status: string;
  createdAt: string; lifecycleStage: string | null; ownerUserId: string | null; ownerName: string | null; ownerState: string | null;
};
export type PracticeLeadPage = {
  items: PracticeLeadListItem[]; total: number; page: number; pageSize: number;
  summary: { matching: number; awaitingQualification: number; qualified: number };
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const PAGE_SIZE = 25;
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const trimOrNull = (value: unknown) => typeof value === 'string' && trim(value) ? trim(value) : null;
const optionalText = (value: unknown) => value === undefined || value === null ? null : typeof value === 'string' ? value : undefined;

function queryText(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw new UiError(400, 'request.invalid');
  return trim(value) ? value : null;
}

/** GET /leads: a page of the firm's leads with complete counts over the same search and filters. */
export async function practiceLeads(actor: StaffSessionActor, query: { search?: unknown; page?: unknown; status?: unknown; source?: unknown; owner?: unknown }): Promise<PracticeLeadPage> {
  const invalid = () => new UiError(400, 'request.invalid');
  const search = queryText(query.search), status = queryText(query.status), source = queryText(query.source), owner = queryText(query.owner);
  let page = 0;
  if (query.page !== undefined) {
    if (typeof query.page !== 'string' || !/^[+-]?\d{1,10}$/.test(trim(query.page))) throw invalid();
    page = Number(trim(query.page));
  }
  // Owner is "me", "unassigned" or an exact user ID; none of them grants access.
  let ownerFilter: Prisma.LeadWhereInput = {};
  if (owner === 'unassigned') ownerFilter = { ownerUserId: null };
  else if (owner === 'me') ownerFilter = { ownerUserId: actor.userId };
  else if (owner !== null) {
    if (!GUID.test(owner) || owner === EMPTY_GUID) throw invalid();
    ownerFilter = { ownerUserId: owner.toLowerCase() };
  }
  if ((search?.length ?? 0) > 100 || page < 0 || page > 10_000 ||
      (status !== null && !(leadStatuses as readonly string[]).includes(status)) ||
      (source !== null && !(leadChannels as readonly string[]).includes(source))) throw invalid();
  if (!(await firmCommercialAuthority(actor))) throw new UiError(403, 'scope.denied');

  const where: Prisma.LeadWhereInput = {
    firmId: actor.firmId, ...ownerFilter,
    ...(search ? { legalName: { contains: trim(search), mode: 'insensitive' } } : {}),
    ...(status ? { status: { in: storedStatuses[status as LeadStatus] } } : {}),
    ...(source ? { source: channelCodes[source] } : {}),
  };
  // Rows and their counts come from one observation, so the summary never describes a different cohort.
  const { counts, rows, owners, leadsWithProposal } = await db.$transaction(async tx => {
    const counts = await tx.lead.groupBy({ by: ['status'], where, _count: { _all: true } });
    const rows = await tx.lead.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: page * PAGE_SIZE, take: PAGE_SIZE,
      select: { id: true, legalName: true, source: true, contactName: true, contactEmail: true, status: true, createdAt: true, ownerUserId: true },
    });
    // Source PracticeLeadQuery.PageAsync: a discovered opportunity alone is not a proposal.
    const leadsWithProposal = rows.length === 0 ? [] : await tx.opportunity.groupBy({
      by: ['leadId'],
      where: { firmId: actor.firmId, leadId: { in: rows.map(row => row.id) }, proposals: { some: { firmId: actor.firmId } } },
    });
    const ownerIds = [...new Set(rows.flatMap(row => row.ownerUserId ? [row.ownerUserId] : []))];
    // An owner is known only while the user belongs to this firm, so no other firm's user is named.
    const owners = await tx.user.findMany({
      where: { id: { in: ownerIds }, OR: [{ grants: { some: { firmId: actor.firmId } } }, { memberships: { some: { firmId: actor.firmId } } }] },
      select: { id: true, displayName: true, email: true, active: true },
    });
    return { counts, rows, owners, leadsWithProposal };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!(await firmCommercialAuthority(actor))) throw new UiError(403, 'scope.denied');

  const count = (ui: LeadStatus) => counts.filter(c => storedStatuses[ui].includes(c.status)).reduce((sum, c) => sum + c._count._all, 0);
  const matching = counts.reduce((sum, c) => sum + c._count._all, 0);
  const known = new Map(owners.map(o => [o.id, o]));
  const proposed = new Set(leadsWithProposal.map(row => row.leadId));
  return {
    items: rows.map(row => {
      const ownerRow = row.ownerUserId ? known.get(row.ownerUserId) : undefined;
      return {
        id: row.id, name: row.legalName, source: channelName(row.source), primaryContactName: row.contactName, primaryContactEmail: row.contactEmail,
        status: uiStatus(row.status), createdAt: row.createdAt.toISOString(),
        lifecycleStage: proposed.has(row.id) ? 'PROPOSAL_OR_LATER' : 'LEAD_INGESTION',
        ownerUserId: row.ownerUserId, ownerName: ownerRow ? ownerRow.displayName ?? ownerRow.email : null,
        ownerState: !row.ownerUserId ? 'UNASSIGNED' : !ownerRow ? 'MISSING' : ownerRow.active ? 'ACTIVE' : 'DISABLED',
      };
    }),
    total: matching, page, pageSize: PAGE_SIZE,
    summary: { matching, awaitingQualification: count('NEW'), qualified: count('QUALIFIED') },
  };
}

const leadLock = (tx: Prisma.TransactionClient, firmId: string) =>
  tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'leads:' + firmId}, 0)) IS NULL AS locked`;

function emailError(email: string): string | null {
  const value = trim(email), at = value.indexOf('@');
  return at > 0 && at === value.lastIndexOf('@') && at < value.length - 1 && !/\s/u.test(value) ? null : 'Contact email is invalid.';
}

/** POST /leads: records a new lead owned by the actor; the request ID is the lead's ID, so a retry returns the same lead. */
export async function createPracticeLead(actor: StaffSessionActor, body: unknown): Promise<{ id: string }> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UiError(400, 'request.invalid');
  const input = body as Record<string, unknown>;
  const requestId = input['requestId'], name = optionalText(input['name']), source = optionalText(input['source']);
  const contactName = optionalText(input['contactName']), contactEmail = optionalText(input['contactEmail']);
  if (typeof requestId !== 'string' || !GUID.test(requestId) || requestId === EMPTY_GUID || name === undefined || source === undefined ||
      contactName === undefined || contactEmail === undefined || (name?.length ?? 0) > 200 || (source?.length ?? 0) > 200 ||
      (contactName?.length ?? 0) > 200 || (contactEmail?.length ?? 0) > 254) throw new UiError(400, 'request.invalid');
  // The source endpoint answers every command refusal except an idempotency conflict with 400 and a code only.
  const refuse = (code: string) => new UiError(code === 'idempotency.conflict' ? 409 : 400, code);
  if (!name || !trim(name) || !source || !trim(source)) throw refuse('crm.invalid');
  const channel = leadChannels.find(c => c.toLowerCase() === trim(source).toLowerCase());
  if (!channel || (contactEmail && trim(contactEmail) && emailError(contactEmail))) throw refuse('crm.invalid');
  if (!(await firmCommercialAuthority(actor))) throw refuse('scope.denied');

  const id = requestId.toLowerCase(), legalName = trim(name), code = channelCodes[channel];
  const primaryName = trimOrNull(contactName), primaryEmail = trimOrNull(contactEmail);
  return db.$transaction(async tx => {
    await leadLock(tx, actor.firmId);
    if (!(await firmCommercialAuthority(actor, new Date(), tx))) throw refuse('scope.denied');
    const owner = await tx.user.findUnique({ where: { id: actor.userId }, select: { active: true } });
    if (!owner?.active) throw refuse('scope.denied');
    const prior = await tx.lead.findUnique({ where: { id } });
    if (prior) {
      if (prior.firmId !== actor.firmId || prior.legalName !== legalName || prior.source !== code || prior.contactName !== primaryName ||
          prior.contactEmail !== primaryEmail || prior.ownerUserId !== actor.userId || prior.consentRestrictions !== null) throw refuse('idempotency.conflict');
      return { id: prior.id };
    }
    // A lead with the same name and the same contact email (or neither with one) needs reviewed resolution.
    const duplicate = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Lead" WHERE "firmId" = ${actor.firmId}::uuid AND upper("legalName") = upper(${legalName})
        AND ((${primaryEmail}::text IS NOT NULL AND "contactEmail" IS NOT NULL AND upper("contactEmail") = upper(${primaryEmail}::text))
          OR (${primaryEmail}::text IS NULL AND "contactEmail" IS NULL)) LIMIT 1`;
    if (duplicate.length) throw refuse('crm.duplicate');
    const createdAt = new Date();
    await tx.lead.create({
      data: {
        id, firmId: actor.firmId, legalName, source: code, contactName: primaryName, contactEmail: primaryEmail,
        ownerUserId: actor.userId, createdBy: actor.userId, createdAt,
      },
    });
    await tx.leadActivity.create({
      data: { firmId: actor.firmId, leadId: id, action: 'LEAD_CREATED', occurredAt: createdAt, actorUserId: actor.userId, toState: 'NEW', sourceChannel: channel, ownerUserId: actor.userId },
    });
    return { id };
  });
}

/** POST /leads/{id}/qualify: moves a new lead to QUALIFIED; an already qualified lead succeeds unchanged. */
export async function qualifyPracticeLead(actor: StaffSessionActor, leadId: string): Promise<void> {
  const denied = () => new UiError(403, 'scope.denied');
  if (!(await firmCommercialAuthority(actor))) throw denied();
  await db.$transaction(async tx => {
    await leadLock(tx, actor.firmId);
    if (!(await firmCommercialAuthority(actor, new Date(), tx))) throw denied();
    const lead = await tx.lead.findFirst({ where: { id: leadId, firmId: actor.firmId }, select: { status: true } });
    if (!lead) throw denied();
    if (storedStatuses.QUALIFIED.includes(lead.status)) return;
    if (!storedStatuses.NEW.includes(lead.status)) throw new UiError(400, 'protected-state.denied');
    await tx.lead.update({ where: { id: leadId }, data: { status: 'QUALIFIED' } });
    await tx.leadActivity.create({
      data: { firmId: actor.firmId, leadId, action: 'LEAD_QUALIFIED', occurredAt: new Date(), actorUserId: actor.userId, fromState: 'NEW', toState: 'QUALIFIED' },
    });
  });
}
