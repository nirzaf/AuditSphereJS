import { internalMatchCodes } from './internal-matches.js';
import { canReadGroupDelivery } from './group-delivery-access.js';
import { componentReviewDecision, componentPackages } from '../reporting/public.js';
import { advancedMethods } from './advanced-calculation.js';
import { buildRun, latestReport, runInputBlocker, runPage, verifyRun } from './consolidation-runs.js';
import { componentPeriodAlignmentReason, componentPeriodClaims } from './consolidation-period-alignment.js';
import { perimeterReadiness } from './group-capability.js';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { hasCapability } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { groupAccess, guarded } from './consolidation-groups.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'mapping.invalid');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const day = (value: Date) => value.toISOString().slice(0, 10);
const integer = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative().max(2147483647));
const positive = integer.pipe(z.int().positive());
const page = positive.refine(n => (n - 1) * 100 <= 2147483647).default(1);
const size = positive.pipe(z.int().max(100)).default(25);
const identifier = z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const history = z.strictObject({ page: positive.default(1), pageSize: size });
const matches = history.extend({ pageSize: positive.pipe(z.int().max(500)).default(100),
  unresolvedOnly: z.enum(['true', 'false']).optional() });
const picker = z.strictObject({ membersPage: positive.default(1), membersPageSize: size,
  memberSearch: z.string().max(100).regex(/^\P{Cc}*$/u).trim().default(''),
  selectedSellerClientId: identifier.optional(), selectedBuyerClientId: identifier.optional() });
const workspace = z.strictObject({ eligiblePackagesPage: page, journalsPage: page, runsPage: page,
  componentsPage: page, readinessPage: page, selectedComponentId: z.uuid().optional() });
const ownership = history.extend({ page: integer.default(0), parentClientId: identifier.optional(),
  childClientId: identifier.optional() }).refine(v => !!v.parentClientId === !!v.childClientId);
const percent = z.string().regex(/^\d{1,20}(\.\d{1,6})?$/).transform(s => new Prisma.Decimal(s)).refine(v => v.lte(100));
const date = z.iso.date().refine(v => !v.startsWith('0000-')).transform(v => new Date(v));
const code = z.string().max(100).trim().min(1).toUpperCase().max(100);
const edge = z.strictObject({ parentClientId: identifier, childClientId: identifier, effectiveFrom: date,
  effectiveTo: date.nullish(), ownershipPercent: percent, economicInterestPercent: percent, method: code,
  controlAssessment: code, evidenceReference: z.string().max(2000).trim().min(1), reviewed: z.literal(true),
  expectedGroupRevision: z.int().positive() }).refine(v => v.parentClientId !== v.childClientId &&
    (!v.effectiveTo || v.effectiveTo >= v.effectiveFrom));

export function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}
function offset(page: number, pageSize: number) {
  if ((page - 1) * pageSize > 2147483647) throw invalid();
  return (page - 1) * pageSize;
}

async function load(tx: Tx, a: Actor, role: string, scopeId: string) {
  const scope = await tx.consolidationScope.findFirst({ where: { id: scopeId, firmId: a.firmId },
    include: { approval: true, group: { select: { code: true, name: true, _count: { select: { members: true } } } },
      correctionSourceComponent: { select: { packageId: true } },
      period: { select: { startDate: true, endDate: true, basis: true } }, _count: { select: { ownershipInterests: true } } } });
  if (!scope) throw denied();
  const access = await groupAccess(tx, a, role, scope.groupId);
  const window = { firmId: a.firmId, groupId: scope.groupId, effectiveFrom: { lte: scope.period.endDate },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: scope.period.startDate } }] };
  const basis = { scopeVersionId: scope.id, groupId: scope.groupId, pinnedGroupRevision: scope.groupRevision,
    currentGroupRevision: 1 + scope.group._count.members };
  return { scope, access, window, basis, role, canRelease: access.manage && role === 'APPROVER' };
}
export type Context = Awaited<ReturnType<typeof load>>;
export function scoped<T>(a: Actor, id: string | ((tx: Tx) => Promise<string>), write: boolean, action: (tx: Tx, ctx: Context) => Promise<T>) {
  return guarded(a, write, async (tx, role) => {
    const ctx = await load(tx, a, role, typeof id === 'string' ? id : await id(tx));
    const result = await action(tx, ctx);
    const current = await groupAccess(tx, a, role, ctx.scope.groupId);
    if (current.manage !== ctx.access.manage || current.prepare !== ctx.access.prepare) throw denied();
    return result;
  });
}
const empty = (page: number, pageSize = 100) => ({ items: [], totalCount: 0, page, pageSize });
async function journalPage(tx: Tx, scopeId: string, page: number) {
  const totalCount = await tx.groupJournal.count({ where: { scopeId } });
  const rows = await tx.groupJournal.findMany({ where: { scopeId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: offset(page, 100), take: 100, include: { reviews: { orderBy: { sequence: 'desc' }, take: 1 } } });
  return { totalCount, page, pageSize: 100, items: rows.map(({ reviews, total, scopeId: _scopeId, ...row }) => {
    const last = reviews[0], approved = last?.action === 'APPROVE';
    return { ...row, totalDebits: total.toFixed(6), totalCreditsAbs: total.toFixed(6),
      status: approved ? 'APPROVED' : last?.action === 'RETURN' ? 'Returned' : 'SUBMITTED', returnReason: last?.reason ?? null,
      approvedByUserId: approved ? last.actorId : null, approvedAt: approved ? last.decidedAt : null };
  }) };
}
const available = <T>(value: T) => ({ available: true, value, errorCode: null, message: null });
async function exceptions(tx: Tx, ctx: Context, page: number, pageSize: number, unresolvedOnly = false) {
  // Database constraints require an explanation for every nonzero difference or residual.
  const where = { scopeId: ctx.scope.id, firmId: ctx.scope.firmId, ...(unresolvedOnly && { approval: null }) };
  const totals = await tx.intercompanyMatch.aggregate({ where, _count: true, _sum: { difference: true, unmatchedResidual: true } });
  const rows = await tx.intercompanyMatch.findMany({ where, include: { approval: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: offset(page, pageSize), take: pageSize });
  return { ...ctx.basis, page, pageSize, totalCount: totals._count,
    totalUnmatchedDifference: totals._sum.difference?.toFixed(6) ?? '0',
    totalGrossUnmatchedExposure: totals._sum.unmatchedResidual?.toFixed(6) ?? '0',
    items: rows.map(m => ({ matchId: m.id, sellerClientId: m.sellerClientId, buyerClientId: m.buyerClientId,
      accountNature: m.accountNature, matchMode: m.matchMode, periodCode: m.periodCode, currency: m.currency,
      transactionReference: m.transactionReference, sellerAmount: m.sellerAmount.toFixed(6), buyerAmount: m.buyerAmount.toFixed(6),
      matchedAmount: m.matchedAmount.toFixed(6), difference: m.difference.toFixed(6), unmatchedResidual: m.unmatchedResidual.toFixed(6),
      differenceReason: m.differenceReason, status: m.approval ? 'APPROVED' : 'SUBMITTED', outsidePerimeterReview: m.outsidePerimeterReview,
      evidenceReference: m.evidenceReference, sellerTaxonomyCode: m.sellerTaxonomyCode, buyerTaxonomyCode: m.buyerTaxonomyCode,
      matchGroupReference: m.matchGroupReference, createdByUserId: m.createdByUserId, createdAt: m.createdAt,
      reviewedByUserId: m.approval?.actorId ?? null, reviewedAt: m.approval?.approvedAt ?? null })) };
}

export async function currentInternalDecision(tx: Tx, a: Actor, scope: Pick<Context['scope'], 'id' | 'firmId' | 'groupId' | 'period'>,
  pin: import('../../generated/prisma/client.js').ComponentPin & { approval: { partnerDecisionId: string | null } | null }) {
  if (!pin.packageId || pin.scopeId !== scope.id || pin.packId) return null;
  const decision = await componentReviewDecision(tx, a, pin.packageId);
  if (!decision || (pin.approval && pin.approval.partnerDecisionId !== decision)) return null;
  const [header] = (await componentPackages(tx, scope, 1, { packageId: pin.packageId })).items;
  if (!header || header.clientId !== pin.clientId || header.calculationHash !== pin.packageHash ||
      header.mappingVersion !== pin.mappingVersion || header.taxonomyVersion !== pin.taxonomyVersion ||
      header.currency !== pin.currency || header.periodBasis !== pin.periodBasis ||
      componentPeriodAlignmentReason(scope.period, { clientName: header.clientLegalName, startDate: header.periodStart,
        endDate: header.periodEnd, basis: header.periodBasis })) return null;
  return decision;
}

/** R23-D08: a place in the group does not open a member's engagement. Only the team of an engagement can offer its figures. */
export const assignedEngagements = async (tx: Tx, a: Actor) =>
  (await readableUiScope(a, 'ENGAGEMENT_READ', new Date(), undefined, tx))?.engagements.map(e => e.id) ?? [];

export const scopeWorkspace = (a: Actor, id: string, query: unknown) => scoped(a, id, false, async (tx, ctx) => {
  const q = parse(workspace, query);
  const { scope: s, access, basis, window } = ctx;
  const where = { firmId: a.firmId, consolidationMembers: { some: window } };
  const totalCount = await tx.client.count({ where });
  const clients = await tx.client.findMany({ where, orderBy: { id: 'asc' }, skip: offset(q.readinessPage, 100),
    take: 100, select: { id: true, name: true } });
  const include = { approval: { include: { translation: { select: { approval: { select: { componentId: true } } } } } },
    client: { select: { name: true } }, pack: { select: { reportingCurrency: true, periodBasis: true, taxonomyVersion: true,
    mappingVersion: true } } } as const;
  const pins = await tx.componentPin.findMany({ where: { scopeId: id }, include, orderBy: { clientId: 'asc' },
    skip: offset(q.componentsPage, 100), take: 100 });
  const selected = q.selectedComponentId && await tx.componentPin.findFirst({ where: { scopeId: id, id: q.selectedComponentId }, include });
  const required = await tx.componentPin.findMany({ where: { scopeId: id, clientId: { in: clients.map(c => c.id) } }, include });
  const byClient = new Map(required.map(pin => [pin.clientId, pin]));
  const periodClaims = new Map((await componentPeriodClaims(tx, id)).map(claim => [claim.componentId, claim]));
  const stale = s.groupRevision !== basis.currentGroupRevision;
  // Recheck a single requested package. A page of pins must never fan out to 100 presentation builds.
  const decision = !stale && access.manage && selected && selected.submittedByUserId !== a.userId
    ? await currentInternalDecision(tx, a, s, selected) : null;
  const reviewedId = decision && selected ? selected.id : null;
  const component = (pin: typeof pins[number]) => {
    const { approval, pack } = pin;
    const approvalBlocker = stale ? 'The group perimeter changed; create a new scope version.'
      : approval ? 'Only a submitted component can be approved.'
      : !access.manage ? 'Current consolidation reviewer authorization is required.'
      : pin.submittedByUserId === a.userId ? 'The component preparer cannot approve the same submission.'
      : pin.id === reviewedId && s.method === 'FULLY_OWNED_SAME_CURRENCY' ? null
      : pin.id === reviewedId ? 'Only fully owned domestic internal components can be approved.'
      : !pack && pin.id !== q.selectedComponentId ? 'Check the current package composition and reviews.'
      : !pack ? 'Current management, accounting and partner approval of the exact package composition is required.' : null;
    return { id: pin.id, clientId: pin.clientId, clientLegalName: pin.client.name, sourceType: pack ? 'EXTERNAL_PACK' : 'INTERNAL_PACKAGE',
      packageId: pin.packageId, externalComponentPackId: pin.packId, packageHash: pin.packageHash, periodBasis: pack?.periodBasis ?? pin.periodBasis,
      taxonomyVersion: pack?.taxonomyVersion ?? pin.taxonomyVersion, mappingVersion: pack?.mappingVersion ?? pin.mappingVersion, currency: pack?.reportingCurrency ?? pin.currency,
      ownershipPercent: pin.ownershipPercent.toFixed(6), controlMethod: 'CONTROLLED', status: approval ? 'APPROVED' : 'SUBMITTED',
      submittedByUserId: pin.submittedByUserId, submittedAt: pin.submittedAt, approvedByUserId: approval?.actorId ?? null,
      approvedAt: approval?.approvedAt ?? null, canApprove: !approvalBlocker, approvalBlocker,
      currentPartnerDecisionId: reviewedId === pin.id ? decision : null,
      currentnessState: stale ? 'STALE' : (approval && pack) || pin.id === reviewedId ? 'CURRENT' : 'UNAVAILABLE',
      currentnessBlockerCode: stale ? 'PERIMETER_STALE' : (approval && pack) || pin.id === reviewedId ? null : pack ? 'COMPONENT_APPROVAL_REQUIRED' : 'SOURCE_UNAVAILABLE' };
  };
  const { blocker: scopeApprovalBlocker } = await perimeterReadiness(tx, a, ctx);
  const deliveryAccess = await canReadGroupDelivery(tx, a, id);
  const runBlocker = await runInputBlocker(tx, s, s.period);
  return { accessMode: 'OPERATIONAL', accessReason: null, currentUserId: a.userId, runBlocker,
    scope: { id, groupId: s.groupId, groupName: s.group.name, groupCode: s.group.code, version: s.version,
      groupRevision: s.groupRevision, periodId: s.periodId, reportingCurrency: s.reportingCurrency, method: s.method,
      priorScopeVersionId: s.priorScopeVersionId, openingRunHash: s.openingRunHash,
      status: s.approval ? 'APPROVED' : 'DRAFT', openingBasis: s.openingBasis, isAdvanced: advancedMethods.some(m => m === s.method),
      supersedesScopeVersionId: s.supersedesScopeVersionId, supersedesComponentId: s.supersedesComponentId },
    canPrepare: access.prepare, canReview: access.manage, canApproveScope: !scopeApprovalBlocker, scopeApprovalBlocker,
    deliverableBlocker: deliveryAccess ? null : 'Current access to every internal package is required for group delivery.',
    canIssueDeliverable: ctx.canRelease && deliveryAccess, canArchiveDeliverable: ctx.canRelease && deliveryAccess, components: pins.map(component), resolvedComponent: selected ? component(selected) : null,
    componentPaging: { page: q.componentsPage, pageSize: 100, totalCount: await tx.componentPin.count({ where: { scopeId: id } }) }, eligiblePackages: access.prepare && !s.approval
      ? await componentPackages(tx, s, q.eligiblePackagesPage, { excludePackageId: s.correctionSourceComponent?.packageId ?? null,
        engagementIds: await assignedEngagements(tx, a) }) : empty(q.eligiblePackagesPage),
    journals: await journalPage(tx, id, q.journalsPage), runs: await runPage(tx, id, q.runsPage),
    latestReport: available(await latestReport(tx, s, a)),
    readinessPaging: { page: q.readinessPage, pageSize: 100, totalCount },
    componentReadiness: available(clients.map(c => {
      const pin = byClient.get(c.id);
      const claim = pin ? periodClaims.get(pin.id) : undefined;
      const periodMismatch = pin && claim ? componentPeriodAlignmentReason(s.period, claim) : null;
      const missingTranslation = pin?.pack && pin.pack.reportingCurrency !== s.reportingCurrency && !pin.approval?.translation?.approval;
      return { clientId: c.id, memberName: c.name, componentState: !pin ? 'NONE' : pin.approval ? 'APPROVED' : 'SUBMITTED',
        componentId: pin?.id ?? null, currency: pin?.pack?.reportingCurrency ?? pin?.currency ?? '', periodBasis: pin?.pack?.periodBasis ?? pin?.periodBasis ?? '',
        taxonomyVersion: pin?.pack?.taxonomyVersion ?? pin?.taxonomyVersion ?? '', mappingVersion: pin?.pack?.mappingVersion ?? pin?.mappingVersion ?? '',
        currencyCompatible: !!pin?.approval && (!!pin.pack || reviewedId === pin.id) && !periodMismatch && !missingTranslation, mismatchReason: !pin ? 'No component has been pinned for this required member.'
          : periodMismatch ?? (!pin.approval ? 'The pinned component is not independently approved.'
            : !pin.pack && reviewedId !== pin.id ? 'Check the current package reviews.'
            : missingTranslation ? 'The foreign component requires an independently reviewed translation.' : null) };
    })),
    intercompanyExceptions: !s.approval || deliveryAccess ? available(await exceptions(tx, ctx, 1, 100))
      : { available: false, value: null, errorCode: 'scope.denied', message: 'Current access to every internal package is required for matching.' } };
});

export const scopeHistory = (a: Actor, id: string, query: unknown, kind: 'matches' | 'deliverables') =>
  scoped(a, id, false, async (tx, ctx) => {
    const q = kind === 'matches' ? parse(matches, query) : parse(history, query);
    offset(q.page, q.pageSize);
    if (kind === 'matches' && ctx.scope.approval && !await canReadGroupDelivery(tx, a, id)) throw denied();
    if (kind === 'matches') return exceptions(tx, ctx, q.page, q.pageSize, 'unresolvedOnly' in q && q.unresolvedOnly === 'true');
    const where = { scopeId: id };
    const totalCount = await tx.groupDeliverable.count({ where });
    const rows = await tx.groupDeliverable.findMany({ where, skip: offset(q.page, q.pageSize), take: q.pageSize,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, createdAt: true, createdByUserId: true,
        runHash: true, deliverableSha256: true, actions: { select: { action: true, actorId: true, decidedAt: true } } } });
    return { page: q.page, pageSize: q.pageSize, totalCount, items: rows.map(({ id, actions, ...row }) => {
      const issue = actions.find(x => x.action === 'ISSUE'), archive = actions.find(x => x.action === 'ARCHIVE');
      return { ...row, deliverableId: id, status: archive ? 'ARCHIVED' : issue ? 'ISSUED' : 'BUILT', revision: actions.length + 1,
        issuedAt: issue?.decidedAt ?? null, issuedByUserId: issue?.actorId ?? null,
        archivedAt: archive?.decidedAt ?? null, archivedByUserId: archive?.actorId ?? null };
    }) };
  });

export const matchOptions = (a: Actor, id: string, query: unknown) => scoped(a, id, false, async (tx, ctx) => {
  const q = parse(picker, query);
  const skip = offset(q.membersPage, q.membersPageSize);
  const eligible = { firmId: a.firmId, consolidationMembers: { some: ctx.window } };
  const where = { ...eligible, name: { contains: q.memberSearch.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const } };
  const select = { id: true, name: true };
  const approved = new Set((await tx.componentPin.findMany({ where: { scopeId: id, approval: { isNot: null } }, select: { clientId: true } })).map(pin => pin.clientId));
  const codes = await tx.$queryRaw<{ code: string }[]>`
    SELECT DISTINCT (line->>'taxonomyCode') COLLATE "C" AS code
    FROM (SELECT c."packId" FROM "ComponentPin" c JOIN "PinApproval" r ON r."componentId" = c.id
          WHERE c."scopeId" = ${id}::uuid ORDER BY c."clientId" LIMIT 501) approved
    JOIN "ExternalPack" p ON p.id = approved."packId"
    CROSS JOIN LATERAL jsonb_array_elements(p.lines) line
    WHERE p."firmId" = ${a.firmId}::uuid AND p."scopeId" = ${id}::uuid
    ORDER BY code LIMIT 501`;
  if (ctx.scope.approval && !await canReadGroupDelivery(tx, a, id)) throw denied();
  const internal = ctx.scope.approval ? await internalMatchCodes(tx, a, id) : null;
  const taxonomyCodes = [...new Set([...codes.map(c => c.code), ...(internal ?? [])])].sort();
  const option = (c: { id: string; name: string }) => ({ clientId: c.id, legalName: c.name, hasApprovedComponent: approved.has(c.id) });
  const totalCount = await tx.client.count({ where });
  const rows = await tx.client.findMany({ where, select, orderBy: { id: 'asc' }, skip, take: q.membersPageSize });
  const resolve = async (clientId?: string) => {
    const row = clientId && await tx.client.findFirst({ where: { ...eligible, id: clientId }, select });
    return row ? option(row) : null;
  };
  return { ...ctx.basis, reportingCurrency: ctx.scope.reportingCurrency, periodStartDate: day(ctx.scope.period.startDate),
    periodEndDate: day(ctx.scope.period.endDate), membershipBlocker: null, members: rows.map(option), membersTruncated: false,
    taxonomyCodes: taxonomyCodes.slice(0, 500), taxonomyCodesTruncated: approved.size > 500 || taxonomyCodes.length > 500, memberSearch: q.memberSearch,
    memberPaging: { page: q.membersPage, pageSize: q.membersPageSize, totalCount },
    resolvedSeller: await resolve(q.selectedSellerClientId), resolvedBuyer: await resolve(q.selectedBuyerClientId) };
});

export const ownershipWorkspace = (a: Actor, id: string, query: unknown) => scoped(a, id, false, async (tx, ctx) => {
  const { page, pageSize, parentClientId, childClientId } = parse(ownership, query);
  const { scope, window, basis, access } = ctx;
  const where = { firmId: a.firmId, scopeId: id, ...(parentClientId && childClientId && { parentClientId, childClientId }) };
  const total = await tx.consolidationOwnership.count({ where });
  const rows = await tx.consolidationOwnership.findMany({ where, skip: offset(page + 1, pageSize), take: pageSize,
    orderBy: [{ effectiveFrom: 'desc' }, { id: 'asc' }],
    include: { parent: { select: { name: true } }, child: { select: { name: true } } } });
  const memberships = await tx.consolidationMember.findMany({ where: window, take: 1001,
    orderBy: [{ client: { name: 'asc' } }, { clientId: 'asc' }, { effectiveFrom: 'asc' }],
    select: { clientId: true, effectiveFrom: true, effectiveTo: true, client: { select: { name: true } } } });
  if (memberships.length > 1000) throw new UiError(400, 'gate.blocked', 'Too many approved membership windows to show all choices.');
  const choices = new Map<string, { clientId: string; legalName: string; membershipWindows: { effectiveFrom: string; effectiveTo: string | null }[] }>();
  for (const m of memberships) {
    const choice = choices.get(m.clientId) ?? { clientId: m.clientId, legalName: m.client.name, membershipWindows: [] };
    choice.membershipWindows.push({ effectiveFrom: day(m.effectiveFrom), effectiveTo: m.effectiveTo && day(m.effectiveTo) });
    choices.set(m.clientId, choice);
  }
  return { accessMode: 'OPERATIONAL', accessReason: null, scopeId: id, groupId: scope.groupId,
    groupName: scope.group.name, scopeVersion: scope.version, groupRevision: scope.groupRevision,
    currentGroupRevision: basis.currentGroupRevision, scopeStatus: scope.approval ? 'APPROVED' : 'DRAFT', scopeMethod: scope.method,
    canAddOwnership: !scope.approval && access.manage && scope.groupRevision === basis.currentGroupRevision && choices.size > 1,
    page, pageSize, total, eligibleMembers: Array.from(choices.values()),
    interests: rows.map(r => ({ id: r.id, parentClientId: r.parentClientId, childClientId: r.childClientId,
      parentLegalName: r.parent.name, childLegalName: r.child.name, effectiveFrom: day(r.effectiveFrom),
      effectiveTo: r.effectiveTo && day(r.effectiveTo), ownershipPercent: r.ownershipPercent.toFixed(),
      economicInterestPercent: r.economicInterestPercent.toFixed(), controlAssessment: r.controlAssessment,
      method: r.method, evidenceReference: r.evidenceReference, status: 'APPROVED' })) };
});

export const addOwnership = (a: Actor, id: string, body: unknown) => scoped(a, id, true, async (tx, ctx) => {
  if (!ctx.access.manage) throw denied();
  const v = parse(edge, body);
  if (ctx.scope.approval) throw new UiError(400, 'gate.blocked', 'Approved perimeter is frozen.');
  const { currentGroupRevision, pinnedGroupRevision, groupId } = ctx.basis;
  if (pinnedGroupRevision !== currentGroupRevision || currentGroupRevision !== v.expectedGroupRevision)
    throw new UiError(409, 'generation.stale', 'The group perimeter changed; create a new scope version.');
  const { parentClientId, childClientId, effectiveFrom, effectiveTo } = v;
  const members = await tx.consolidationMember.findMany({ where: { AND: [ctx.window,
    { clientId: { in: [parentClientId, childClientId] }, effectiveFrom: { lte: effectiveFrom },
      OR: [{ effectiveTo: null }, ...(effectiveTo ? [{ effectiveTo: { gte: effectiveTo } }] : [])] }] },
    select: { clientId: true } });
  if (new Set(members.map(m => m.clientId)).size !== 2)
    throw new UiError(400, 'gate.blocked', 'Both ownership entities must be approved members of the group perimeter.');
  const pair = { scopeId: id, parentClientId, childClientId };
  if (await tx.consolidationOwnership.findFirst({ where: pair, select: { id: true } }))
    throw new UiError(409, 'idempotency.conflict', 'This ownership relationship already exists in the scope.');
  const [check] = await tx.$queryRaw<{ cycle: boolean }[]>`SELECT ownership_cycle(${id}::uuid,
    ${parentClientId}::uuid, ${childClientId}::uuid) AS cycle`;
  if (check?.cycle !== false) throw new UiError(400, 'mapping.invalid', 'The ownership relationship would create a circular hierarchy.');
  const result = await tx.consolidationOwnership.create({ data: { ...pair, firmId: a.firmId, groupId,
    effectiveFrom, effectiveTo: effectiveTo ?? null, ownershipPercent: v.ownershipPercent,
    economicInterestPercent: v.economicInterestPercent, method: v.method, controlAssessment: v.controlAssessment,
    evidenceReference: v.evidenceReference, createdByUserId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.ownership.added',
    detail: { firmId: a.firmId, groupId, scopeId: id, ownershipId: result.id, pinnedGroupRevision } } });
  return { value: result.id };
});

export const approvePerimeter = (a: Actor, id: string) => scoped(a, id, true, async (tx, ctx) => {
  if (!ctx.access.manage) throw denied();
  if (ctx.scope.groupRevision !== ctx.basis.currentGroupRevision) throw new UiError(409, 'generation.stale');
  const { blocker, acceptanceId } = await perimeterReadiness(tx, a, ctx);
  if (blocker || !acceptanceId) throw new UiError(400, 'gate.blocked', blocker ?? 'Missing method acceptance.');
  await tx.perimeterApproval.create({ data: { scopeId: id, acceptanceId, actorId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.perimeter.approved',
    detail: { firmId: a.firmId, scopeId: id, acceptanceId } } });
  return { value: true };
});

export const calculateRun = (a: Actor, scopeId: string) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  const { calculation } = await buildRun(tx, ctx.scope, a);
  const prior = await tx.consolidationRun.findUnique({ where: { scopeId_runHash: { scopeId, runHash: calculation.runHash } } });
  if (prior) {
    await verifyRun(tx, ctx.scope, prior, a);
    return { value: prior.id };
  }
  const run = await tx.consolidationRun.create({ data: { ...calculation, scopeId, createdByUserId: a.userId }, select: { id: true } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.run.calculated',
    detail: { firmId: a.firmId, scopeId, runId: run.id, runHash: calculation.runHash } } });
  return { value: run.id };
});

export const approveRun = (a: Actor, runId: string) => scoped(a, async tx => {
  const run = await tx.consolidationRun.findFirst({ where: { id: runId, scope: { firmId: a.firmId } }, select: { scopeId: true } });
  if (!run) throw denied();
  return run.scopeId;
}, true, async (tx, ctx) => {
  if (!ctx.access.manage) throw denied();
  const run = await tx.consolidationRun.findFirst({ where: { id: runId, scopeId: ctx.scope.id }, include: { approval: true } });
  if (!run) throw denied();
  if (run.approval || run.createdByUserId === a.userId)
    throw new UiError(400, 'mapping.invalid', 'Only a separate reviewer can approve a submitted balanced run.');
  await verifyRun(tx, ctx.scope, run, a);
  await tx.runApproval.create({ data: { runId, actorId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.run.approved',
    detail: { firmId: a.firmId, scopeId: run.scopeId, runId, runHash: run.runHash } } });
  return { value: true };
});

const internalInput = z.strictObject({ clientId: identifier, engagementId: identifier, packageId: identifier,
  ownershipPercent: z.union([percent, z.int().min(0).max(100).transform(n => new Prisma.Decimal(n))]),
  controlMethod: z.literal('CONTROLLED'), periodBasis: z.string().min(1).max(100),
  taxonomyVersion: z.string().min(1).max(200), mappingVersion: identifier });

export const pinInternal = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  const input = parse(internalInput, body);
  const { scope, basis } = ctx;
  const { clientId, packageId, engagementId, ownershipPercent, periodBasis, taxonomyVersion, mappingVersion } = input;
  if (!await hasCapability(tx, a.userId, 'ENGAGEMENT_READ', { firmId: a.firmId, clientId, engagementId })) throw denied();
  if (scope.approval || scope.groupRevision !== basis.currentGroupRevision) throw new UiError(409, 'idempotency.conflict');
  if (!ownershipPercent.eq(100) && !advancedMethods.some(m => m === scope.method)) throw invalid();
  if (scope.correctionSourceComponent?.packageId === packageId)
    throw blocked('A correction requires a separately reviewed replacement package, not the package it corrects.');
  const [p] = (await componentPackages(tx, scope, 1, { packageId })).items;
  if (!p) throw invalid();
  if (p.clientId !== clientId || p.engagementId !== engagementId) throw denied();
  if (scope.translationPolicyVersionId) {
    const policy = await tx.currencyConfiguration.findFirst({ where: { id: scope.translationPolicyVersionId,
      firmId: a.firmId, approval: { isNot: null } }, select: { functionalCurrency: true, presentationCurrency: true } });
    if (!policy || ![policy.functionalCurrency, policy.presentationCurrency].includes(p.currency)) throw invalid();
  } else if (p.currency !== scope.reportingCurrency) throw invalid();
  if (p.periodBasis !== periodBasis || p.taxonomyVersion !== taxonomyVersion ||
    p.mappingVersion !== mappingVersion) throw invalid();
  const periodMismatch = componentPeriodAlignmentReason(scope.period, { clientName: p.clientLegalName,
    startDate: p.periodStart, endDate: p.periodEnd, basis: p.periodBasis });
  if (periodMismatch) throw blocked(periodMismatch);
  if (await tx.componentPin.findFirst({ where: { scopeId, clientId } })) throw new UiError(409, 'idempotency.conflict');
  const pin = await tx.componentPin.create({ data: { scopeId, clientId, packageId, ownershipPercent, periodBasis,
    taxonomyVersion, mappingVersion, currency: p.currency, packageHash: p.calculationHash, submittedByUserId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.component.pinned',
    detail: { firmId: a.firmId, scopeId, componentId: pin.id, packageId, packageHash: p.calculationHash } } });
  return { value: pin.id };
});
