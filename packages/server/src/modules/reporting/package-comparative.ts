import type { PortalFinanceGrant } from '../../platform/portal-auth.js';
import { Prisma } from '../../generated/prisma/client.js';
import { grantCoversScope, planningCapability, roleCapabilityAllowed, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { BUILD_PACKAGE, invalidPackage, packageRequestHash, readPackageRequest, type PackageRequest } from './package-request.js';
import { packageValidationStatus } from './package-validation.js';

type Tx = Prisma.TransactionClient;
type Option = { id: string; engagementId: string; framework: string; periodStart: string; periodEnd: string;
  currency: string; basis: string; status: 'VALIDATED'; restated: boolean; restatementId: string | null; restatementBasis: string | null };
const denied = () => new UiError(403, 'scope.denied');
const roles = ['ADJUSTMENT_MANAGE', 'ADJUSTMENT_POST'] as const;

export async function comparativeOptions(tx: Tx, userId: string, scope: Scope) {
  const { firmId, clientId } = scope;
  const at = new Date();
  const members = await tx.membership.findMany({ where: { userId, firmId, clientId, user: { active: true } },
    select: { role: true, engagementId: true, user: { select: { role: true } } } });
  const grants = await tx.roleGrant.findMany({ where: { firmId, userId, revokedAt: null, grantedAt: { lte: at },
    capability: { in: ['ENGAGEMENT_READ', ...roles] },
    AND: [{ OR: [{ clientId: null, engagementId: null }, { clientId }] }], OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
    select: { firmId: true, clientId: true, engagementId: true, capability: true } });
  const ids = members.filter(m => {
    const allowed = (cap: 'ENGAGEMENT_READ' | typeof roles[number]) => roleCapabilityAllowed(m.role, cap, m.user.role) &&
      grants.some(g => g.capability === cap && grantCoversScope(g, { firmId, clientId, engagementId: m.engagementId }));
    return allowed('ENGAGEMENT_READ') && roles.some(allowed);
  }).map(m => Prisma.sql`${m.engagementId}::uuid`);
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<Omit<Option, 'restated' | 'restatementId' | 'restatementBasis'>[]>`
    SELECT v."packageId" AS id, v."engagementId", b.request->>'framework' AS framework,
      b.request->>'periodStart' AS "periodStart", b.request->>'periodEnd' AS "periodEnd",
      v.currency, v."periodBasis" AS basis, 'VALIDATED' AS status
    FROM validated_component_packages v JOIN "FinancialPackage" p ON p.id = v."packageId"
    JOIN "FinancialPackageBuild" b ON b."operationId" = p."operationId"
    WHERE v."firmId" = ${firmId}::uuid AND v."clientId" = ${clientId}::uuid
      AND v."engagementId" IN (${Prisma.join(ids)})
    ORDER BY "periodEnd" DESC, v."packageId" LIMIT 100`;
  // An approved restatement supersedes its original comparative: it must not remain selectable,
  // and the restated package carries the explicit restatement it is bound to.
  const restatements = await tx.clientPeriodRestatement.findMany({
    where: { firmId, clientId, approval: { isNot: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, originalPackageId: true, revisedPackageId: true, revisedBasis: true },
  });
  const superseded = new Set(restatements.map(r => r.originalPackageId));
  const restatedBy = new Map<string, (typeof restatements)[number]>();
  for (const restatement of restatements) if (!restatedBy.has(restatement.revisedPackageId)) restatedBy.set(restatement.revisedPackageId, restatement);
  return rows.filter(o => !superseded.has(o.id)).map(o => {
    const restatement = restatedBy.get(o.id);
    return { ...o, restated: !!restatement, restatementId: restatement?.id ?? null, restatementBasis: restatement?.revisedBasis ?? null };
  });
}
const mapping = { taxonomy: { select: { name: true } }, decision: { select: { dataset: { select: {
  period: { select: { id: true, priorPeriodId: true, basis: true, startDate: true, endDate: true, currency: true } },
  book: { select: { code: true, basis: true, currency: true, periodId: true } },
} } } } } as const;
type Context = Prisma.PeriodMappingGetPayload<{ select: typeof mapping }>;
const date = (d: Date) => d.toISOString().slice(0, 10);

export function compatibleBooks(current: Context, prior: Context, start: string, end: string, currency: string) {
  const a = current.decision.dataset, b = prior.decision.dataset;
  return !!a.book && !!b.book && a.period.priorPeriodId === b.period.id &&
    a.book.periodId === a.period.id && b.book.periodId === b.period.id &&
    date(b.period.startDate) === start && date(b.period.endDate) === end && b.period.endDate < a.period.startDate &&
    a.book.code.toUpperCase() === b.book.code.toUpperCase() && current.taxonomy.name === prior.taxonomy.name &&
    [a.book, b.period, b.book, a.period].every(v => v.currency === currency && v.basis.toUpperCase() === a.period.basis.toUpperCase());
}

// Package and build records are append-only. A cross-engagement reference additionally binds revision and calculation hash.
export async function comparativeSource(tx: Tx, scope: Scope, reader: string | readonly PortalFinanceGrant[], request: PackageRequest, currency: string) {
  const selection = request.supplementaryInformation?.comparative;
  if (!selection) return undefined;
  const { firmId, clientId } = scope;
  const prior = await tx.financialPackage.findFirst({ where: { id: selection.packageId,
    build: { firmId, clientId, operation: { type: BUILD_PACKAGE, state: 'COMPLETED' } } },
    select: { id: true, currency: true, calculationHash: true, supplementaryHash: true, validations: true,
      build: { select: { engagementId: true, request: true, requestHash: true, mapping: { select: mapping } } } } });
  if (!prior) throw denied();
  const { engagementId } = prior.build;
  const target = { firmId, clientId, engagementId };
  if (typeof reader === 'string') {
    const at = new Date();
    if (!await planningCapability(tx, reader, 'ENGAGEMENT_READ', target, at) ||
      !await planningCapability(tx, reader, 'ADJUSTMENT_MANAGE', target, at) &&
      !await planningCapability(tx, reader, 'ADJUSTMENT_POST', target, at)) throw denied();
  } else if (!reader.some(g => g.firmId === firmId && g.clientId === clientId && g.engagementId === engagementId)) {
    throw denied();
  }
  const input = readPackageRequest(prior.build.request);
  if (packageRequestHash(input) !== prior.build.requestHash || prior.currency !== currency ||
      packageValidationStatus(prior.supplementaryHash, prior.validations) !== 'VALIDATED' ||
      input.framework !== request.framework || input.periodEnd >= request.periodStart)
    throw invalidPackage('Choose a validated earlier package with the same framework and currency.');
  const cross = engagementId !== scope.engagementId;
  if (cross) {
    const current = await tx.periodMapping.findFirst({ where: { ...scope, id: request.mappingVersionId }, select: mapping });
    if (!current || !compatibleBooks(current, prior.build.mapping, input.periodStart, input.periodEnd, currency))
      throw invalidPackage('Cross-engagement comparisons require linked periods and compatible books, basis, currency and taxonomy.');
  }
  // A restated prior period must be compared to its approved restated package. Selecting the
  // superseded original (or another package of that restated period) is refused explicitly.
  const restatements = await tx.clientPeriodRestatement.findMany({
    where: { firmId, clientId, periodId: prior.build.mapping.decision.dataset.period.id, approval: { isNot: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, originalPackageId: true, revisedPackageId: true, revisedBasis: true, evidenceReference: true },
  });
  const superseded = restatements.some(r => r.originalPackageId === prior.id);
  const restatement = restatements.find(r => r.revisedPackageId === prior.id);
  if (superseded)
    throw invalidPackage('The selected comparative package was superseded by an approved restatement of the prior period; select the restated package.');
  if (restatements.length && !restatement)
    throw invalidPackage('The prior period was restated; compare only to its approved restated package.');
  // An unexplained opening bridge residual is an explicit difference: it must be reconciled before
  // a comparative can be selected, so bridged figures are never silently treated as agreed.
  const currentPeriod = await tx.clientReportingPeriod.findFirst({
    where: { firmId, clientId, startDate: new Date(request.periodStart + 'T00:00:00.000Z'),
      endDate: new Date(request.periodEnd + 'T00:00:00.000Z') }, select: { id: true } });
  const openingBridge = currentPeriod ? await tx.clientPeriodRollforwardReceipt.findFirst({
    where: { firmId, clientId, successorPeriodId: currentPeriod.id },
    select: { id: true, residual: true, status: true, evidence: true } }) : null;
  if (openingBridge && openingBridge.status !== 'RECONCILED')
    throw invalidPackage('The current period has an unexplained opening balance residual; reconcile the opening bridge before selecting a comparative.');
  const [count] = await tx.$queryRaw<{ populated: boolean }[]>`SELECT jsonb_array_length(lines) > 0 AS populated
    FROM "FinancialPackage" WHERE id = ${prior.id}::uuid`;
  return { id: prior.id, scope: target, input, calculationHash: prior.calculationHash, populated: !!count?.populated,
    binding: cross ? { revision: 1, calculationHash: prior.calculationHash } : undefined,
    restatement: restatement ? { id: restatement.id, revisedBasis: restatement.revisedBasis,
      evidenceReference: restatement.evidenceReference } : undefined,
    openingBridge: openingBridge ? { id: openingBridge.id, residual: openingBridge.residual.toFixed(6),
      status: openingBridge.status, evidence: openingBridge.evidence } : undefined };
}
