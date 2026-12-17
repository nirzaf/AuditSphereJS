import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { accountingGeneration } from '../fieldwork/public.js';
import { cashFacts, packageReviewContext } from './cash-review.js';
import { comparativeSource } from './package-comparative.js';
import { supplementaryDigest } from './package-calculation.js';
import { BUILD_PACKAGE, packageRequestHash, readPackageRequest } from './package-request.js';
import { presentationContext } from './package-presentation.js';
import { currentStatementPin } from './statement-pins.js';
import { packageValidationStatus } from './package-validation.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const packageHash = z.string().regex(/^[a-f0-9]{64}$/);
const maxStatePackages = 25;
const unavailableState = () => new UiError(409, 'gate.blocked', 'No bounded current validated external-source package is available for this period.');

// Recheck package, comparative and cash-review lineage inside the caller's scoped snapshot.
export async function externalDraftPackagePins(tx: Tx, actor: Actor, clientId: string, periodId: string,
  period: { currency: string; startDate: Date; endDate: Date }) {
  const dateStart = period.startDate.toISOString().slice(0, 10), dateEnd = period.endDate.toISOString().slice(0, 10);
  const seat = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), clientId, tx);
  const eligible = new Set<string>();
  for (const engagement of seat?.engagements ?? []) {
    const scope = { firmId: actor.firmId, clientId, engagementId: engagement.id };
    if (engagement.clientId === clientId &&
      (await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope) || await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope)))
      eligible.add(engagement.id);
  }
  if (!eligible.size) throw deny();
  const candidate = await tx.financialPackage.findMany({
    where: { currency: period.currency, build: { firmId: actor.firmId, clientId, engagementId: { in: [...eligible] },
      operation: { state: 'COMPLETED', type: BUILD_PACKAGE },
      mapping: { review: { isNot: null }, decision: { periodId, currency: period.currency,
        dataset: { periodId, currency: period.currency, bookId: null, importState: 'SEALED' } } } } },
    orderBy: { id: 'asc' }, take: maxStatePackages + 1,
    select: { id: true, calculationHash: true, currency: true, supplementaryHash: true, validations: true,
      build: { select: { firmId: true, clientId: true, engagementId: true, generation: true, requestHash: true, request: true,
        operation: { select: { id: true, result: true } }, snapshot: { select: { resultHash: true } },
        mapping: { select: { id: true, createdByUserId: true, review: { select: { reviewedByUserId: true, reviewRevision: true } },
          chart: { select: { status: true } }, taxonomy: { select: { status: true } },
          decision: { select: { id: true, sourceIdentityHash: true, acceptedByUserId: true, entity: true,
            dataset: { select: { id: true, normalizedDatasetDigest: true, importedByUserId: true } } } } } } } } },
  });
  if (!candidate.length || candidate.length > maxStatePackages) throw unavailableState();
  const pins = [];
  for (const pkg of candidate) {
    const { firmId, clientId: packageClientId, engagementId, mapping, operation, snapshot, generation, requestHash } = pkg.build;
    const scope = { firmId, clientId: packageClientId, engagementId };
    const { decision, review } = mapping;
    if (!review || review.reviewedByUserId === mapping.createdByUserId || mapping.chart.status !== 'APPROVED' ||
      mapping.taxonomy.status !== 'APPROVED' || decision.acceptedByUserId === decision.dataset.importedByUserId ||
      decision.sourceIdentityHash !== decision.dataset.normalizedDatasetDigest ||
      !packageHash.safeParse(pkg.calculationHash).success || !packageHash.safeParse(snapshot.resultHash).success ||
      packageValidationStatus(pkg.supplementaryHash, pkg.validations) !== 'VALIDATED' ||
      !z.object({ id: z.literal(pkg.id), calculationHash: z.literal(pkg.calculationHash) }).safeParse(operation.result).success) continue;
    const selected = await tx.periodSourceDecision.findFirst({
      where: { ...scope, periodId, currency: pkg.currency, entity: decision.entity, dataset: { bookId: null } },
      orderBy: { generation: 'desc' }, select: { id: true },
    });
    if (selected?.id !== decision.id || BigInt((await accountingGeneration(tx, scope)).inputGeneration) !== generation) continue;
    const request = readPackageRequest(pkg.build.request);
    if (request.periodStart !== dateStart || request.periodEnd !== dateEnd || packageRequestHash(request) !== requestHash) continue;
    try {
      const evidence = await packageReviewContext(actor, pkg.id, tx);
      if (!isDeepStrictEqual(evidence.scope, scope) || !evidence.view.approved) continue;
      const prior = await comparativeSource(tx, scope, actor.userId, request, pkg.currency);
      if (prior && !(await cashFacts(tx, prior.scope, prior.id, null)).view.approved) continue;
      if (!request.supplementaryInformation ||
        supplementaryDigest(request.supplementaryInformation, pkg.currency, prior?.binding) !== pkg.supplementaryHash) continue;
      pins.push({ id: pkg.id, calculationHash: pkg.calculationHash, currency: pkg.currency, engagementId,
        sourceId: decision.id, sourceHash: decision.sourceIdentityHash, mappingId: mapping.id, mappingReview: review.reviewRevision,
        operationId: operation.id, requestHash, generation: String(generation), snapshotHash: snapshot.resultHash,
        cashLinkDigest: evidence.view.linkDigest, cashReviewId: evidence.view.latestReviewId,
        comparative: prior ? { id: prior.id, calculationHash: prior.calculationHash } : null });
    } catch (e) {
      // Other-period comparative evidence or an exact package authority may be unavailable. Do not disclose the package.
      if (e instanceof UiError && [400, 403, 409].includes(e.getStatus())) continue;
      throw e;
    }
  }
  if (!pins.length) throw unavailableState();
  return pins;
}

export async function visibleExternalPackageApprovalBlocker(tx: Tx, actor: Actor, clientId: string, periodId: string,
  period: { currency: string; startDate: Date; endDate: Date }): Promise<'returned' | 'superseded' | null> {
  try {
    const pins = await externalDraftPackagePins(tx, actor, clientId, periodId, period);
    // This is a positive-only finding, not an enumeration or coverage claim.
    if (pins.length !== 1) return null;
    const pkg = pins[0]!;
    const scope = { firmId: actor.firmId, clientId, engagementId: pkg.engagementId };
    const candidates = await tx.statementPin.findMany({ where: { packageId: pkg.id, package: { build: scope },
      predecessorId: { not: null }, composition: { isNot: null } }, take: 2, include: { composition: { select: { id: true } } } });
    if (candidates.length !== 1) return null;
    const pin = candidates[0]!;
    const compositionId = pin.composition?.id;
    if (!compositionId) return null;
    const presentation = await presentationContext(tx, actor, pkg.id, { layoutVersionId: pin.layoutId });
    const m = presentation.metadata;
    if (!presentation.validated || !isDeepStrictEqual(presentation.scope, scope) || m.packageId !== pkg.id ||
      m.packageCalculationHash !== pkg.calculationHash || String(presentation.generation) !== pkg.generation ||
      m.periodId !== periodId || m.bookId !== null || m.currency !== period.currency ||
      m.periodStart !== period.startDate.toISOString().slice(0, 10) || m.periodEnd !== period.endDate.toISOString().slice(0, 10) ||
      !currentStatementPin(presentation, pin)) return null;
    const exact = { packageId: pkg.id, compositionId };
    const latest = (stage: string) => tx.packageDecision.findFirst({ where: { ...exact, stage }, orderBy: { sequence: 'desc' },
      select: { sequence: true, decision: true, actorId: true, evidenceMode: true } });
    const [management, accounting, partner] = await Promise.all(
      ['MANAGEMENT_APPROVAL', 'ACCOUNTING_REVIEW', 'PARTNER_APPROVAL'].map(latest));
    // Report an exact retained rework decision, never infer one from a missing approval.
    const last = [management, accounting, partner].reduce((current, decision) =>
      decision && (!current || decision.sequence > current.sequence) ? decision : current, null as typeof management);
    if (last?.decision === 'CHANGES_REQUIRED' || last?.decision === 'REJECTED') return 'returned';

    if (management?.decision !== 'APPROVED' || accounting?.decision !== 'APPROVED' || partner?.decision !== 'APPROVED' ||
      accounting.evidenceMode !== 'SIGNED_IN' || partner.evidenceMode !== 'SIGNED_IN' ||
      !accounting.actorId || !partner.actorId || accounting.actorId === partner.actorId ||
      !(accounting.sequence < partner.sequence && partner.sequence < management.sequence)) return null;
    // Confirm there really was an earlier upstream approval ahead of both signed reviews.
    // Missing receipts, or a chain that never had two independent approvals, are unknown here.
    return await tx.packageDecision.findFirst({ where: { ...exact, stage: 'MANAGEMENT_APPROVAL',
      sequence: { lt: accounting.sequence }, decision: 'APPROVED' }, select: { id: true } }) ? 'superseded' : null;
  } catch (error) {
    if (error instanceof UiError && [400, 403, 409].includes(error.getStatus())) return null;
    throw error;
  }
}
