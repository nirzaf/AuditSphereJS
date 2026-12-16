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
  groupId: z.uuid(), periodId: z.uuid(), expectedGroupRevision: z.int().positive(),
  reportingCurrency: z.string().trim().toUpperCase().nullish().transform(v => v || 'QAR').pipe(z.string().regex(/^[A-Z]{3}$/)),
  method: z.string().trim().toUpperCase().pipe(z.enum([domestic, translated, ...advancedMethods])),
  openingBasis: z.string().trim().min(1), priorScopeVersionId: z.uuid().nullish(),
  supersedesScopeVersionId: z.uuid().nullish(), supersedesComponentId: z.uuid().nullish(),
  exchangeRateSetVersionId: z.uuid().nullish(), translationPolicyVersionId: z.uuid().nullish(),
  translationRateDate: z.iso.date().refine(s => !s.startsWith('0000-')).nullish(),
  translationRateType: z.string().trim().toUpperCase().nullish(),
});

type Period = { id: string; clientId: string; clientName: string; code: string; startDate: Date; endDate: Date;
  basis: string; currency: string; status: string };

function eligible(tx: Prisma.TransactionClient, firmId: string, groupId: string, periodId: string | null) {
  return tx.$queryRaw<Period[]>`
    SELECT p.id, p."clientId", c.name AS "clientName", p."periodCode" AS code,
      p."startDate", p."endDate", p.basis, p.currency, p.status
    FROM "ClientReportingPeriod" p JOIN "Client" c ON c.id = p."clientId" AND c."firmId" = p."firmId"
    WHERE p."firmId" = ${firmId}::uuid AND (${periodId}::uuid IS NULL OR p.id = ${periodId}::uuid)
      AND p."startDate" > DATE '0001-01-01' AND p."startDate" <= p."endDate"
      AND EXISTS (SELECT FROM "ConsolidationMember" m WHERE m."firmId" = p."firmId"
        AND m."groupId" = ${groupId}::uuid AND m."clientId" = p."clientId"
        AND m."effectiveFrom" <= p."endDate" AND (m."effectiveTo" IS NULL OR m."effectiveTo" >= p."startDate"))
    ORDER BY p."endDate" DESC, c.name, p."periodCode", p.id LIMIT 500`;
}

export const scopeOptions = (a: Actor, groupId: string) => guarded(a, false, async (tx, role) => {
  await requirePreparation(tx, a, role, groupId);
  const { firmId } = a;
  const group = await tx.consolidationGroup.findUniqueOrThrow({ where: { firmId_id: { firmId, id: groupId } },
    include: { _count: { select: { members: true } } } });
  const periods = (await eligible(tx, firmId, groupId, null)).map(p => ({
    id: p.id, code: p.code, clientName: p.clientName, basis: p.basis, currency: p.currency, status: p.status,
    startDate: date(p.startDate), endDate: date(p.endDate),
  }));
  const currencies = [...new Set(periods.map(p => p.currency.trim().toUpperCase()).filter(s => s.length === 3))].sort();
  if (currencies.length > 100) throw new UiError(400, 'scope.limit');
  const sets = await tx.currencyConfiguration.findMany({ where: { firmId, kind: 'SET', approval: { isNot: null } },
    orderBy: [{ code: 'asc' }, { version: 'asc' }], take: 200 });
  const policies = await tx.currencyConfiguration.findMany({ where: { firmId, kind: 'POLICY', approval: { isNot: null } },
    orderBy: [{ presentationCurrency: 'asc' }, { code: 'asc' }], take: 200 });
  const enabled = sets.length > 0 && policies.length > 0;
  const scopes = await tx.consolidationScope.findMany({ where: { firmId, groupId },
    orderBy: [{ version: 'desc' }, { id: 'asc' }], take: 500 });
  await requirePreparation(tx, a, role, groupId);
  return { groupId, groupCode: group.code, groupName: group.name, groupRevision: 1 + group._count.members,
    canCreateScope: true, periods, currencies,
    methods: [{ code: domestic, label: 'Fully owned · same currency', enabled: true,
      guidance: 'Enabled first profile. All submitted components must remain 100% controlled and in the selected reporting currency.' },
    { code: translated, label: 'Controlled foreign operation translation', enabled, guidance: enabled
      ? 'Requires an approved matching rate set and translation policy; profile acceptance and component translations remain separate gates.'
      : 'Unavailable until an approved exchange-rate set and translation policy exist.' }],
    approvedRateSets: sets.map(s => ({ id: s.id, code: s.code, version: s.version,
      effectiveFrom: s.effectiveFrom && date(s.effectiveFrom), effectiveTo: s.effectiveTo && date(s.effectiveTo) })),
    approvedTranslationPolicies: policies.map(p => ({ id: p.id, code: p.code, functionalCurrency: p.functionalCurrency,
      presentationCurrency: p.presentationCurrency, closingRateType: 'CLOSING', averageRateType: 'AVERAGE', historicalRateType: 'HISTORICAL' })),
    approvedPriorScopes: [],
    existingScopes: scopes.map(s => ({ id: s.id, periodId: s.periodId, reportingCurrency: s.reportingCurrency,
      method: s.method, openingBasis: s.openingBasis, exchangeRateSetVersionId: s.exchangeRateSetVersionId,
      translationPolicyVersionId: s.translationPolicyVersionId, translationRateDate: s.translationRateDate && date(s.translationRateDate),
      translationRateType: s.translationRateType, priorScopeVersionId: null, groupRevision: s.groupRevision, status: 'DRAFT',
      supersedesScopeVersionId: null, supersedesComponentId: null })),
    guidance: periods.length
      ? 'Options are limited to this explicitly granted group. Advanced methods remain unavailable until their separate owner-acceptance and execution gates are satisfied.'
      : 'A valid client reporting period overlapping an approved group membership is required before a scope can be created.' };
});

export const createScope = (a: Actor, body: unknown) => guarded(a, true, async (tx, role) => {
  const input = scopeInput.safeParse(body);
  if (!input.success) throw new UiError(400, 'request.invalid', 'Review the group revision and scope inputs.');
  const { firmId, userId } = a;
  const { groupId, periodId, method, reportingCurrency, openingBasis, expectedGroupRevision,
    exchangeRateSetVersionId, translationPolicyVersionId, translationRateDate, translationRateType } = input.data;
  await requirePreparation(tx, a, role, groupId);
  const groupRevision = 1 + await tx.consolidationMember.count({ where: { firmId, groupId } });
  if (groupRevision !== expectedGroupRevision) throw new UiError(409, 'generation.stale',
    'The accounting group perimeter changed after these options were loaded. Refresh and review the current group basis before creating a scope.');
  const [period] = await eligible(tx, firmId, groupId, periodId);
  if (!period) throw blocked('The selected reporting period is not eligible for the current group perimeter.');
  if (input.data.supersedesScopeVersionId || input.data.supersedesComponentId)
    throw blocked('A correction requires an authorized source component from this group and period.');
  if (input.data.priorScopeVersionId || openingBasis !== 'INITIAL_CONSOLIDATION')
    throw blocked('A group roll-forward requires an approved prior consolidation scope and run.');
  if (method === translated || method === 'FOREIGN_CURRENCY_RESERVE_V1') {
    if (!exchangeRateSetVersionId || !translationPolicyVersionId || !translationRateDate ||
      !['CLOSING', 'AVERAGE', 'HISTORICAL'].includes(translationRateType ?? ''))
      throw blocked('Foreign-currency consolidation requires an approved rate set, policy, date and rate type.');
    const approved = { firmId, approval: { isNot: null } };
    const set = await tx.currencyConfiguration.findFirst({ where: { ...approved, id: exchangeRateSetVersionId, kind: 'SET' } });
    const policy = await tx.currencyConfiguration.findFirst({ where: { ...approved, id: translationPolicyVersionId,
      kind: 'POLICY', presentationCurrency: reportingCurrency } });
    if (!set || !policy) throw blocked('The selected approved foreign-currency policy and rate set do not match the reporting currency.');
  } else if (exchangeRateSetVersionId || translationPolicyVersionId || translationRateDate || translationRateType) {
    throw blocked('A same-currency scope cannot pin translation inputs.');
  }
  const last = await tx.consolidationScope.findFirst({ where: { firmId, groupId, periodId },
    orderBy: { version: 'desc' }, select: { version: true } });
  const version = (last?.version ?? 0) + 1;
  const scope = await tx.consolidationScope.create({ data: { firmId, groupId, periodId, groupRevision, version,
    clientId: period.clientId, createdByUserId: userId, method, reportingCurrency, openingBasis,
    exchangeRateSetVersionId: exchangeRateSetVersionId ?? null, translationPolicyVersionId: translationPolicyVersionId ?? null,
    translationRateDate: translationRateDate ? new Date(translationRateDate) : null, translationRateType: translationRateType ?? '' } });
  await tx.securityEvent.create({ data: { actorId: userId, action: 'consolidation.scope.created',
    detail: { firmId, groupId, periodId, scopeId: scope.id, groupRevision, version } } });
  await requirePreparation(tx, a, role, groupId);
  return { value: scope.id };
});

async function requirePreparation(tx: Prisma.TransactionClient, a: Actor, role: string, groupId: string) {
  if (!(await groupAccess(tx, a, role, groupId)).prepare) throw new UiError(403, 'scope.denied');
}
