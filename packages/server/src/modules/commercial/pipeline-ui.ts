import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { opportunityAcceptanceStanding } from './client-acceptance-ui.js';

/**
 * GET /api/ui/pipeline (source CommercialPipelineQuery.GetAsync and the /pipeline endpoint).
 * A read-only cross-lead board grouped by opportunity stage. It changes no stage: stages move only
 * through proposals, client responses and conversion. Counts, totals and cards come from one
 * observation, so a column never describes a different cohort.
 */
export const PIPELINE_STAGES = ['DISCOVERY', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST'] as const;
export const PIPELINE_PAGE_SIZE = 10;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const day = (date: Date) => date.toISOString().slice(0, 10);
const validCurrency = (value: string | null): value is string => value !== null && /^[A-Z]{3}$/.test(value);

/** Normalize the offset without losing the sub-millisecond part (PostgreSQL stores six fractional digits). */
function cursorInstant(text: string): string | null {
  const at = new Date(text);
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1 || at.getUTCFullYear() > 9999) return null;
  const fraction = /:\d{2}:(?:\d{2})\.(\d+)(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(text.trim())?.[1] ?? '';
  if (/[1-9]/.test(fraction.slice(6))) return null; // A nonzero finer instant cannot name a stored card.
  const extra = fraction.slice(3, 6).padEnd(3, '0');
  const utc = at.toISOString();
  return extra === '000' ? utc : utc.slice(0, -1) + extra + 'Z';
}

type PipelinePageKey = { id: string; createdAt: string };

export type PipelineCard = {
  id: string; leadId: string; leadName: string; clientId: string | null; clientName: string | null; serviceRoute: string;
  periodStart: string; periodEnd: string; expectedFee: string | null; currency: string | null; probability: string | null;
  ownerUserId: string | null; ownerName: string | null; ownerState: 'UNASSIGNED' | 'MISSING' | 'DISABLED' | 'ACTIVE';
  nextAction: string | null; createdAt: string; proposalId: string | null; proposalRevision: string | null; proposalStatus: string | null;
  proposalRevisions: number; acceptanceProcess: string; acceptanceStatus: string; canPrepareCommercial: boolean;
};
export type PipelineStage = {
  stage: string; count: number; totals: { currency: string; count: number; expectedFee: string }[];
  unavailableCurrencyCount: number; items: PipelineCard[]; hasMore: boolean;
};
export type CommercialPipeline = { stages: PipelineStage[]; pageSize: number; clients: { id: string; name: string }[]; clientsHaveMore: boolean };

/** A query value is absent, one string, or invalid (a repeated parameter is not a filter). */
function single(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw new UiError(400, 'request.invalid');
  return value;
}
/** Source NullIfEmpty: a blank filter is no filter. */
const nonBlank = (value: string | null) => (value !== null && trim(value) ? value : null);

export async function commercialPipeline(actor: StaffSessionActor, query: Record<string, unknown>): Promise<CommercialPipeline> {
  const invalid = () => new UiError(400, 'request.invalid');
  const owner = nonBlank(single(query['owner'])), serviceText = nonBlank(single(query['service'])), currencyText = nonBlank(single(query['currency']));
  const clientText = single(query['clientId']), stageText = single(query['stage']);
  const beforeAtText = single(query['beforeCreatedAt']), beforeIdText = single(query['beforeId']);
  const clientRaw = clientText === '' ? null : clientText, beforeAtRaw = beforeAtText === '' ? null : beforeAtText, beforeIdRaw = beforeIdText === '' ? null : beforeIdText;
  // The endpoint takes a continuation whole or not at all.
  if ((stageText === null) !== (beforeAtRaw === null) || (beforeAtRaw === null) !== (beforeIdRaw === null)) throw invalid();
  if (clientRaw !== null && !GUID.test(clientRaw)) throw invalid();
  const clientId = clientRaw?.toLowerCase() ?? null;
  let cursor: { stage: string; at: string; id: string } | null = null;
  if (stageText !== null && beforeAtRaw !== null && beforeIdRaw !== null) {
    const at = cursorInstant(beforeAtRaw);
    if (at === null || !GUID.test(beforeIdRaw)) throw invalid();
    cursor = { stage: stageText, at, id: beforeIdRaw.toLowerCase() };
  }

  // Owner is "me", "unassigned" or an exact user ID; none of them grants access.
  let ownerWhere: Prisma.OpportunityWhereInput = {};
  if (owner === 'unassigned') ownerWhere = { ownerUserId: null };
  else if (owner === 'me') ownerWhere = { ownerUserId: actor.userId };
  else if (owner !== null) {
    if (!GUID.test(owner) || owner === EMPTY_GUID) throw invalid();
    ownerWhere = { ownerUserId: owner.toLowerCase() };
  }
  const service = serviceText === null ? null : trim(serviceText);
  const currency = currencyText === null ? null : trim(currencyText).toUpperCase();
  if ((service !== null && (service.length === 0 || service.length > 100)) || clientId === EMPTY_GUID ||
      (currency !== null && !/^[A-Z]{3}$/.test(currency)) ||
      (cursor !== null && (!(PIPELINE_STAGES as readonly string[]).includes(cursor.stage) || cursor.id === EMPTY_GUID))) throw invalid();
  if (!(await firmCommercialAuthority(actor))) throw new UiError(403, 'scope.denied');

  const optionsWhere: Prisma.OpportunityWhereInput = {
    firmId: actor.firmId, ...ownerWhere,
    ...(service !== null ? { serviceRoute: service } : {}),
    ...(currency !== null ? { currency } : {}),
  };
  // The client of an opportunity is its prospect under evaluation, or the converted client.
  const where: Prisma.OpportunityWhereInput = clientId === null ? optionsWhere
    : { AND: [optionsWhere, { OR: [{ acceptanceClientId: clientId }, { acceptanceClientId: null, practiceClientId: clientId }] }] };
  const stages: readonly string[] = cursor === null ? PIPELINE_STAGES : [cursor.stage];

  const view = await db.$transaction(async tx => {
    const ownerSql = owner === 'unassigned' ? Prisma.sql`AND o."ownerUserId" IS NULL`
      : owner === 'me' ? Prisma.sql`AND o."ownerUserId" = ${actor.userId}::uuid`
      : owner !== null ? Prisma.sql`AND o."ownerUserId" = ${owner.toLowerCase()}::uuid` : Prisma.empty;
    const optionScope = Prisma.sql`o."firmId" = ${actor.firmId}::uuid
      ${service !== null ? Prisma.sql`AND o."serviceRoute" = ${service}` : Prisma.empty}
      ${currency !== null ? Prisma.sql`AND o.currency = ${currency}` : Prisma.empty} ${ownerSql}`;
    const clientOptions = await tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT c.id::text AS id, COALESCE(c."commercialName", c."legalName", c.name) AS name FROM "Client" c
      WHERE c."firmId" = ${actor.firmId}::uuid AND EXISTS (
        SELECT 1 FROM "Opportunity" o WHERE ${optionScope} AND COALESCE(o."acceptanceClientId", o."practiceClientId") = c.id)
      ORDER BY COALESCE(c."commercialName", c."legalName", c.name), c.id LIMIT 101`;
    const groups = await tx.opportunity.groupBy({
      by: ['stage', 'currency'], where: { AND: [where, { stage: { in: [...stages] }, expectedFee: { not: null }, currency: { not: null } }] },
      _count: { _all: true }, _sum: { expectedFee: true },
    });
    const stageCounts = await tx.opportunity.groupBy({ by: ['stage'], where: { AND: [where, { stage: { in: [...stages] } }] }, _count: { _all: true } });
    const pages = new Map<string, PipelinePageKey[]>();
    for (const stage of stages) {
      const stageScope = Prisma.sql`${optionScope} AND o.stage = ${stage}
        ${clientId === null ? Prisma.empty : Prisma.sql`AND COALESCE(o."acceptanceClientId", o."practiceClientId") = ${clientId}::uuid`}`;
      let after = Prisma.empty;
      if (cursor !== null) {
        // A continuation that no longer belongs to the filtered stage cannot mix two cohorts.
        const [anchor] = await tx.$queryRaw<{ id: string }[]>`
          SELECT o.id FROM "Opportunity" o WHERE ${stageScope} AND o.id = ${cursor.id}::uuid AND o."createdAt" = ${cursor.at}::timestamptz`;
        if (!anchor) throw invalid();
        after = Prisma.sql`AND (o."createdAt" < ${cursor.at}::timestamptz OR
          (o."createdAt" = ${cursor.at}::timestamptz AND o.id > ${cursor.id}::uuid))`;
      }
      // Use the same stored timestamp for the sort, the exclusive page boundary and the next card token.
      pages.set(stage, await tx.$queryRaw<PipelinePageKey[]>`
        SELECT o.id, to_char(o."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
        FROM "Opportunity" o WHERE ${stageScope} ${after} ORDER BY o."createdAt" DESC, o.id ASC LIMIT ${PIPELINE_PAGE_SIZE + 1}`);
    }

    const ids = [...pages.values()].flatMap(rows => rows.slice(0, PIPELINE_PAGE_SIZE).map(row => row.id));
    const shown = await tx.opportunity.findMany({ where: { AND: [where, { id: { in: ids } }] } });
    const clientOf = (o: { acceptanceClientId: string | null; practiceClientId: string | null }) => o.acceptanceClientId ?? o.practiceClientId;
    const clientIds = [...new Set(shown.flatMap(o => clientOf(o) ?? []))];
    const ownerIds = [...new Set(shown.flatMap(o => o.ownerUserId ?? []))];
    const [leads, clients, owners, proposals] = await Promise.all([
      tx.lead.findMany({ where: { firmId: actor.firmId, id: { in: [...new Set(shown.map(o => o.leadId))] } }, select: { id: true, legalName: true } }),
      tx.client.findMany({ where: { firmId: actor.firmId, id: { in: clientIds } }, select: { id: true, name: true, legalName: true, commercialName: true } }),
      // An owner is known only while the user belongs to this firm, so no other firm's user is named.
      tx.user.findMany({
        where: { id: { in: ownerIds }, OR: [{ grants: { some: { firmId: actor.firmId } } }, { memberships: { some: { firmId: actor.firmId } } }] },
        select: { id: true, displayName: true, email: true, active: true },
      }),
      tx.opportunityProposal.findMany({ where: { firmId: actor.firmId, opportunityId: { in: ids } }, select: { id: true, opportunityId: true, revision: true, status: true } }),
    ]);
    const standing = await opportunityAcceptanceStanding(tx, actor.firmId, shown.map(o => ({ ...o, acceptanceClientId: clientOf(o) })));
    return { clientOptions, groups, stageCounts, pages, shown, leads, clients, owners, proposals, standing, clientOf };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (!(await firmCommercialAuthority(actor))) throw new UiError(403, 'scope.denied');

  const { clientOptions, groups, stageCounts, pages, shown, leads, clients, owners, proposals, standing, clientOf } = view;
  const opportunities = new Map(shown.map(o => [o.id, o]));
  const leadNames = new Map(leads.map(l => [l.id, l.legalName]));
  const clientNames = new Map(clients.map(c => [c.id, c.commercialName ?? c.legalName ?? c.name]));
  const knownOwners = new Map(owners.map(o => [o.id, o]));
  const revisionCounts = new Map<string, number>();
  const latest = new Map<string, (typeof proposals)[number]>();
  for (const p of proposals) {
    revisionCounts.set(p.opportunityId, (revisionCounts.get(p.opportunityId) ?? 0) + 1);
    const prior = latest.get(p.opportunityId);
    if (!prior || p.revision > prior.revision || (p.revision === prior.revision && p.id > prior.id)) latest.set(p.opportunityId, p);
  }
  const card = (key: PipelinePageKey): PipelineCard => {
    const o = opportunities.get(key.id)!;
    const known = o.ownerUserId ? knownOwners.get(o.ownerUserId) : undefined;
    const clientId = clientOf(o), proposal = latest.get(o.id), acceptance = standing.get(o.id)!;
    return {
      id: o.id, leadId: o.leadId, leadName: leadNames.get(o.leadId) ?? 'Lead', clientId, clientName: clientId ? clientNames.get(clientId) ?? null : null,
      serviceRoute: o.serviceRoute, periodStart: day(o.periodStart), periodEnd: day(o.periodEnd),
      expectedFee: o.expectedFee === null ? null : o.expectedFee.toFixed(6), currency: o.currency,
      probability: o.probability === null ? null : o.probability.toFixed(6),
      ownerUserId: o.ownerUserId, ownerName: known ? known.displayName ?? known.email : null,
      ownerState: !o.ownerUserId ? 'UNASSIGNED' : !known ? 'MISSING' : known.active ? 'ACTIVE' : 'DISABLED',
      nextAction: o.nextAction, createdAt: key.createdAt.replace(/(\.\d{3})000Z$/, '$1Z'),
      proposalId: proposal?.id ?? null, proposalRevision: proposal ? proposal.revision.toString() : null, proposalStatus: proposal?.status ?? null,
      proposalRevisions: revisionCounts.get(o.id) ?? 0, ...acceptance,
    };
  };
  return {
    stages: stages.map(stage => {
      // Currencies are never combined or converted; only well-formed codes are totalled.
      const valid = groups.filter(g => g.stage === stage && validCurrency(g.currency))
        .sort((a, b) => (a.currency! < b.currency! ? -1 : a.currency! > b.currency! ? 1 : 0));
      const count = stageCounts.find(s => s.stage === stage)?._count._all ?? 0;
      const rows = pages.get(stage)!;
      return {
        stage, count,
        totals: valid.map(g => ({ currency: g.currency!, count: g._count._all, expectedFee: g._sum.expectedFee!.toFixed(6) })),
        unavailableCurrencyCount: count - valid.reduce((sum, g) => sum + g._count._all, 0),
        items: rows.slice(0, PIPELINE_PAGE_SIZE).map(card), hasMore: rows.length > PIPELINE_PAGE_SIZE,
      };
    }),
    pageSize: PIPELINE_PAGE_SIZE, clients: clientOptions.slice(0, 100), clientsHaveMore: clientOptions.length > 100,
  };
}
