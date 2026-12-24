import { verifyRun } from './consolidation-runs.js';
import { currentInternalDecision } from './consolidation-workspace.js';
import { translationObservation } from './consolidation-translation.js';
import { advancedMethods } from './advanced-calculation.js';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { groupAccess, guarded } from './consolidation-groups.js';

const domestic = 'FULLY_OWNED_SAME_CURRENCY';
const translated = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1';
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const date = (d: Date) => d.toISOString().slice(0, 10);
const scopeInput = z.strictObject({
  requestKey: z.uuid().optional(),
  groupId: z.uuid(), periodId: z.uuid(), expectedGroupRevision: z.int().positive(),
  reportingCurrency: z.string().trim().toUpperCase().nullish().transform(v => v || 'QAR').pipe(z.string().regex(/^[A-Z]{3}$/)),
  method: z.string().trim().toUpperCase().pipe(z.enum([domestic, translated, ...advancedMethods])),
  expectedOpeningRunHash: z.string().regex(/^[a-f0-9]{64}$/).nullish(),
  openingBasis: z.string().trim().min(1), priorScopeVersionId: z.uuid().nullish(),
  supersedesScopeVersionId: z.uuid().nullish(), supersedesComponentId: z.uuid().nullish(),
  exchangeRateSetVersionId: z.uuid().nullish(), translationPolicyVersionId: z.uuid().nullish(),
  translationRateDate: z.iso.date().refine(s => !s.startsWith('0000-')).nullish(),
  translationRateType: z.string().trim().toUpperCase().nullish(),
});

type Period = { id: string; clientId: string; clientName: string; code: string; startDate: Date; endDate: Date;
  basis: string; currency: string; status: string };

const periodPageSize = 500;
function eligible(tx: Prisma.TransactionClient, firmId: string, groupId: string, periodId: string | null, page = 1) {
  return tx.$queryRaw<Period[]>`
    SELECT p.id, p."clientId", c.name AS "clientName", p."periodCode" AS code,
      p."startDate", p."endDate", p.basis, p.currency, p.status
    FROM "ClientReportingPeriod" p JOIN "Client" c ON c.id = p."clientId" AND c."firmId" = p."firmId"
    WHERE p."firmId" = ${firmId}::uuid AND (${periodId}::uuid IS NULL OR p.id = ${periodId}::uuid)
      AND p."startDate" > DATE '0001-01-01' AND p."startDate" <= p."endDate"
      AND EXISTS (SELECT FROM "ConsolidationMember" m WHERE m."firmId" = p."firmId"
        AND m."groupId" = ${groupId}::uuid AND m."clientId" = p."clientId"
        AND m."effectiveFrom" <= p."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= p."startDate"))
    ORDER BY p."endDate" DESC, c.name, p."periodCode", p.id
    LIMIT ${periodPageSize + 1} OFFSET ${(page - 1) * periodPageSize}`;
}

const priorPageSize = 100;
const configurationPageSize = 200;
const pageNumber = (size: number) => z.string().regex(/^[1-9]\d*$/).transform(Number)
  .pipe(z.int().max(Math.floor(2147483647 / size) + 1)).default(1);
const optionsQuery = z.strictObject({
  requestKey: z.uuid().optional(),
  correctionScopeId: z.uuid().optional(),
  periodPage: pageNumber(periodPageSize),
  priorPage: pageNumber(priorPageSize),
  policyPage: pageNumber(configurationPageSize),
  rateSetPage: pageNumber(configurationPageSize),
}).refine(q => !q.correctionScopeId || (!q.requestKey && q.periodPage === 1 && q.priorPage === 1 &&
  q.policyPage === 1 && q.rateSetPage === 1));

export const scopeOptions = (a: Actor, groupId: string, query: unknown = {}) => guarded(a, false, async (tx, role) => {
  await requirePreparation(tx, a, role, groupId);
  const parsed = optionsQuery.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Review the scope selection and page numbers.');
  const { periodPage, priorPage, policyPage, rateSetPage, requestKey, correctionScopeId } = parsed.data;
  const { firmId } = a;
  const group = await tx.consolidationGroup.findUniqueOrThrow({ where: { firmId_id: { firmId, id: groupId } },
    include: { _count: { select: { members: true } } } });
  const scopes = await tx.consolidationScope.findMany({
    where: { firmId, groupId, id: correctionScopeId, ...(requestKey && { createdByUserId: a.userId, requestKey }) }, include: { approval: true },
    orderBy: [{ version: 'desc' }, { id: 'asc' }], take: 500 });
  const source = correctionScopeId ? scopes[0] : undefined;
  if (correctionScopeId && !source) throw new UiError(404, 'not.found');
  const rows = await eligible(tx, firmId, groupId, source?.periodId ?? null, periodPage);
  const periods = rows.slice(0, periodPageSize).map(p => ({
    id: p.id, code: p.code, clientName: p.clientName, basis: p.basis, currency: p.currency, status: p.status,
    startDate: date(p.startDate), endDate: date(p.endDate),
  }));
  const currencies = [...new Set(periods.map(p => p.currency.trim().toUpperCase()).filter(s => s.length === 3))].sort();
  if (currencies.length > 100) throw new UiError(400, 'scope.limit');
  // Corrections must retain the approved settings even when newer lists have displaced them.
  const pinned = (id: string | null | undefined) => source ? { id: { in: id ? [id] : [] } } : {};
  const sets = await tx.currencyConfiguration.findMany({
    where: { firmId, kind: 'SET', approval: { isNot: null },
      ...pinned(source?.exchangeRateSetVersionId) },
    orderBy: [{ code: 'asc' }, { version: 'asc' }, { id: 'asc' }],
    skip: (rateSetPage - 1) * configurationPageSize, take: configurationPageSize + 1 });
  const policies = await tx.currencyConfiguration.findMany({
    where: { firmId, kind: 'POLICY', approval: { isNot: null },
      ...pinned(source?.translationPolicyVersionId) },
    orderBy: [{ presentationCurrency: 'asc' }, { code: 'asc' }, { id: 'asc' }],
    skip: (policyPage - 1) * configurationPageSize, take: configurationPageSize + 1 });
  const enabled = sets.length > 0 && policies.length > 0;
  const approvedPriorScopes = await tx.$queryRaw<{ id: string; periodId: string; version: number; method: string;
    currency: string; translationPolicyVersionId: string | null; approvedRun: string; nextPeriodId: string; periodCode: string }[]>`
    SELECT s.id, s."periodId", s.version, s.method, s."reportingCurrency" AS currency, s."translationPolicyVersionId",
      r."runHash" AS "approvedRun", n.id AS "nextPeriodId", p."periodCode"
    FROM "ConsolidationScope" s JOIN "PerimeterApproval" a ON a."scopeId" = s.id
      JOIN "ClientReportingPeriod" p ON p.id = s."periodId"
      JOIN "ClientReportingPeriod" n ON n."firmId" = s."firmId" AND n."clientId" = s."clientId"
        AND n."startDate" = p."endDate" + 1 AND n.basis = p.basis
      JOIN LATERAL (SELECT id, "runHash" FROM "ConsolidationRun" WHERE "scopeId" = s.id
        ORDER BY "createdAt" DESC, id DESC LIMIT 1) r ON true
      JOIN "RunApproval" ra ON ra."runId" = r.id
    WHERE s."firmId" = ${firmId}::uuid AND s."groupId" = ${groupId}::uuid AND (
      (s.method = ${domestic} AND s."reportingCurrency" = n.currency) OR
      (s.method = ${translated} AND n.currency = p.currency AND reviewed_translation_opening(s.id)))
      AND s."groupRevision" = ${1 + group._count.members} AND n.id = ANY(${periods.map(p => p.id)}::uuid[])
      AND (${!source} OR (s.id = ${source?.priorScopeVersionId ?? null}::uuid AND r."runHash" = ${source?.openingRunHash ?? null}::text))
    ORDER BY p."endDate" DESC, s.version DESC, s.id, n.id
    LIMIT ${priorPageSize + 1} OFFSET ${(priorPage - 1) * priorPageSize}`;
  await requirePreparation(tx, a, role, groupId);
  return { groupId, groupCode: group.code, groupName: group.name, groupRevision: 1 + group._count.members,
    canCreateScope: true, periods, currencies, periodPage, hasMorePeriods: rows.length > periodPageSize,
    methods: [{ code: domestic, label: 'Fully owned · same currency', enabled: true,
      guidance: 'Enabled first profile. All submitted components must remain 100% controlled and in the selected reporting currency.' },
    { code: translated, label: 'Controlled foreign operation translation', enabled, guidance: enabled
      ? 'Use an approved matching rate set and policy. The next period requires the same policy and an approved translation of every foreign component. Its reserve carries forward.'
      : 'Unavailable until an approved exchange-rate set and translation policy exist.' }],
    rateSetPage, hasMoreRateSets: sets.length > configurationPageSize,
    policyPage, hasMorePolicies: policies.length > configurationPageSize,
    approvedRateSets: sets.slice(0, configurationPageSize).map(s => ({ id: s.id, code: s.code, version: s.version,
      effectiveFrom: s.effectiveFrom && date(s.effectiveFrom), effectiveTo: s.effectiveTo && date(s.effectiveTo) })),
    approvedTranslationPolicies: policies.slice(0, configurationPageSize).map(p => ({ id: p.id, code: p.code, functionalCurrency: p.functionalCurrency,
      presentationCurrency: p.presentationCurrency, closingRateType: 'CLOSING', averageRateType: 'AVERAGE', historicalRateType: 'HISTORICAL' })),
    ...(requestKey && { recoveredScopeId: scopes[0]?.id ?? null }),
    priorPage, hasMorePriorScopes: approvedPriorScopes.length > priorPageSize,
    approvedPriorScopes: approvedPriorScopes.slice(0, priorPageSize),
    existingScopes: scopes.map(s => ({ id: s.id, periodId: s.periodId, reportingCurrency: s.reportingCurrency,
      method: s.method, openingBasis: s.openingBasis, exchangeRateSetVersionId: s.exchangeRateSetVersionId,
      translationPolicyVersionId: s.translationPolicyVersionId, translationRateDate: s.translationRateDate && date(s.translationRateDate),
      translationRateType: s.translationRateType, priorScopeVersionId: s.priorScopeVersionId, openingRunHash: s.openingRunHash,
      groupRevision: s.groupRevision, status: s.approval ? 'APPROVED' : 'DRAFT',
      supersedesScopeVersionId: s.supersedesScopeVersionId, supersedesComponentId: s.supersedesComponentId })),
    guidance: periods.length
      ? 'Options are limited to this explicitly granted group. Advanced methods remain unavailable until their separate owner-acceptance and execution gates are satisfied.'
      : periodPage > 1 ? 'No periods remain on this page. Return to an earlier page.'
      : 'A valid client reporting period overlapping an approved group membership is required before a scope can be created.' };
});

export const createScope = (a: Actor, body: unknown) => guarded(a, true, async (tx, role) => {
  const input = scopeInput.safeParse(body);
  if (!input.success) throw new UiError(400, 'request.invalid', 'Review the group revision and scope inputs.');
  const { firmId, userId } = a;
  const { requestKey, groupId, periodId, method, reportingCurrency, openingBasis, expectedGroupRevision,
    exchangeRateSetVersionId, translationPolicyVersionId, translationRateDate, translationRateType } = input.data;
  await requirePreparation(tx, a, role, groupId);
  const groupRevision = 1 + await tx.consolidationMember.count({ where: { firmId, groupId } });
  if (groupRevision !== expectedGroupRevision) throw new UiError(409, 'generation.stale',
    'The accounting group perimeter changed after these options were loaded. Refresh and review the current group basis before creating a scope.');
  const [period] = await eligible(tx, firmId, groupId, periodId);
  if (!period) throw blocked('The selected reporting period is not eligible for the current group perimeter.');
  const { priorScopeVersionId, expectedOpeningRunHash: openingRunHash } = input.data;
  const translation = {
    exchangeRateSetVersionId: exchangeRateSetVersionId ?? null, translationPolicyVersionId: translationPolicyVersionId ?? null,
    translationRateDate: translationRateDate ? new Date(translationRateDate) : null, translationRateType: translationRateType ?? '',
  };
  const supersedesScopeVersionId = input.data.supersedesScopeVersionId?.toLowerCase() ?? null;
  const supersedesComponentId = input.data.supersedesComponentId?.toLowerCase() ?? null;
  if ((supersedesScopeVersionId === null) !== (supersedesComponentId === null))
    throw blocked('A correction requires both its source scope and source component.');
  if (supersedesScopeVersionId && supersedesComponentId) {
    if ((method !== domestic && method !== translated) || !['INITIAL_CONSOLIDATION', 'APPROVED_PRIOR_SCOPE'].includes(openingBasis))
      throw blocked('Component correction drafts require a supported fully owned consolidation.');
    const source = await tx.consolidationScope.findFirst({
      where: { id: supersedesScopeVersionId, firmId, groupId, groupRevision, periodId, clientId: period.clientId,
        method, reportingCurrency, openingBasis, priorScopeVersionId: priorScopeVersionId ?? null,
        openingRunHash: openingRunHash ?? null,
        ...(method === translated && { ...translation, approval: { isNot: null } }) },
      select: { id: true, firmId: true, groupId: true, approval: { select: { acceptanceId: true } },
        period: { select: { startDate: true, endDate: true, basis: true } },
        componentPins: { where: { id: supersedesComponentId, ownershipPercent: 100 },
          include: { approval: { select: { actorId: true, partnerDecisionId: true } } } } },
    });
    const component = source?.componentPins[0];
    if (!source || !component?.approval || component.approval.actorId === component.submittedByUserId)
      throw blocked('Choose an independently approved component with the same group, period, currency, opening and translation settings.');
    if (method === translated && (!component.packId || component.packageId || !source.approval?.acceptanceId))
      throw blocked('A translated correction requires an approved perimeter and an external component.');
    if (!(component.packId && !component.packageId)) {
      const unavailable = () => blocked('A currently readable, independently reviewed internal component on an approved perimeter is required.');
      if (!source.approval || !component.packageId || component.packId || !component.approval.partnerDecisionId) throw unavailable();
      if (await currentInternalDecision(tx, a, source, component) !== component.approval.partnerDecisionId) throw unavailable();
      const [basis] = await tx.$queryRaw<{ current: boolean }[]>`
        SELECT internal_perimeter_current(${source.id}::uuid, ${source.approval.acceptanceId}::uuid) AS "current"`;
      if (!basis?.current) throw unavailable();
    }
  }
  if (openingBasis === 'APPROVED_PRIOR_SCOPE') {
    if (!priorScopeVersionId || !openingRunHash || (method !== translated && (method !== domestic || reportingCurrency !== period.currency)))
      throw blocked('Select a compatible fully owned predecessor and its approved run.');
    const prior = await tx.consolidationScope.findFirst({ where: { id: priorScopeVersionId, firmId, groupId,
      groupRevision, method, reportingCurrency, clientId: period.clientId, approval: { isNot: null },
      period: { basis: period.basis, endDate: new Date(period.startDate.getTime() - 86_400_000) } },
      include: { approval: true, runs: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, include: { approval: true } } } });
    const run = prior?.runs[0];
    if (!prior || !run?.approval || run.runHash !== openingRunHash)
      throw new UiError(409, 'generation.stale', 'Refresh and select the approved run from the immediately preceding period.');
    await verifyRun(tx, prior, run, a);
    if (method === translated) {
      const [basis] = await tx.$queryRaw<{ valid: boolean }[]>`
        SELECT reviewed_translation_opening(${prior.id}::uuid) AND currency = ${period.currency} AS valid
        FROM "ClientReportingPeriod" WHERE id = ${prior.periodId}::uuid`;
      if (!basis?.valid || !translationPolicyVersionId || prior.translationPolicyVersionId !== translationPolicyVersionId)
        throw blocked('Foreign roll-forward requires the same policy and currency and an approved translation of every foreign component.');
    }
  } else if (openingBasis !== 'INITIAL_CONSOLIDATION' || priorScopeVersionId || openingRunHash)
    throw blocked('A group roll-forward requires an approved prior consolidation scope and run.');
  let observationId: string | undefined;
  if (method === translated || method === 'FOREIGN_CURRENCY_RESERVE_V1') {
    const result = await translationObservation(tx, { firmId, reportingCurrency, ...translation });
    if (result.blocker !== null) throw blocked(result.blocker);
    observationId = result.observationId;
  } else if (exchangeRateSetVersionId || translationPolicyVersionId || translationRateDate || translationRateType) {
    throw blocked('A same-currency scope cannot pin translation inputs.');
  }
  // guarded holds the firm write lock until the scope and audit event commit.
  if (requestKey && await tx.consolidationScope.findFirst({
    where: { firmId, groupId, createdByUserId: userId, requestKey }, select: { id: true },
  })) throw new UiError(409, 'idempotency.conflict', 'This scope request has already been recorded.');
  const last = await tx.consolidationScope.findFirst({ where: { firmId, groupId, periodId },
    orderBy: { version: 'desc' }, select: { version: true } });
  const version = (last?.version ?? 0) + 1;
  const scope = await tx.consolidationScope.create({ data: { requestKey, firmId, groupId, periodId, groupRevision, version,
    clientId: period.clientId, createdByUserId: userId, method, reportingCurrency, openingBasis,
    priorScopeVersionId: priorScopeVersionId ?? null, openingRunHash: openingRunHash ?? null,
    supersedesScopeVersionId, supersedesComponentId, ...translation } });
  await tx.securityEvent.create({ data: { actorId: userId, action: 'consolidation.scope.created',
    detail: { firmId, groupId, periodId, scopeId: scope.id, groupRevision, version,
      ...(openingRunHash && { priorScopeVersionId, openingRunHash }),
      ...(supersedesScopeVersionId && { supersedesScopeVersionId, supersedesComponentId }),
      ...(observationId ? { observationId } : {}) } } });
  await requirePreparation(tx, a, role, groupId);
  return { value: scope.id };
});

async function requirePreparation(tx: Prisma.TransactionClient, a: Actor, role: string, groupId: string) {
  if (!(await groupAccess(tx, a, role, groupId)).prepare) throw new UiError(403, 'scope.denied');
}
