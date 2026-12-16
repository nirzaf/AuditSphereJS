import { comparativeSource } from './package-comparative.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockPeriodWork, requireIntakeScope, selectedPackageLedger } from '../fieldwork/public.js';
import { cashDigests, storedCash } from './cash-digest.js';
import { cashReviewIntentHash } from './cash-lineage.js';
import { invalidPackage, readPackageRequest } from './package-request.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'revision.stale', 'Reload the source links and latest decision before reviewing.');
const input = z.strictObject({ requestId: z.uuid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000'),
  decision: z.string().trim().toUpperCase().pipe(z.enum(['APPROVED', 'RETURNED'])), reason: z.string().trim().max(2000).refine(v => !v.includes('\0')).nullish(),
  expectedLinkDigest: z.string().trim().regex(/^[a-f\d]{64}$/i).toLowerCase(), expectedPreviousReviewId: z.uuid().toLowerCase().nullable() });

async function inspect(tx: Tx, actor: Actor, id: string, writing: boolean) {
  if (!actor.staff) throw denied();
  await requireStaffSession(tx, actor);
  const record = await tx.financialPackage.findFirst({ where: { id, build: { firmId: actor.firmId } },
    select: { build: { select: { engagementId: true } } } });
  if (!record) throw denied();
  const scope = await requireIntakeScope(tx, actor, record.build.engagementId, false);
  if (writing) await lockPeriodWork(tx, actor, scope);
  const reviewer = await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', scope);
  if (!reviewer && (writing || !await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope))) throw denied();
  return cashFacts(tx, scope, id, reviewer ? actor.userId : null);
}

// Called only after the staff scope or operational portal membership has been verified.
export async function cashFacts(tx: Tx, scope: Scope, id: string, reviewerId: string | null) {
  const data = await tx.financialPackage.findFirst({ where: { id, build: { ...scope, operation: { state: 'COMPLETED' } } },
    select: { createdAt: true, currency: true, calculationHash: true, cashFlow: true, cashEvidence: true,
      build: { select: { actorId: true, generation: true, request: true, requestHash: true, mapping: { select: { decision: { select: {
      periodId: true, currency: true, entity: true, dataset: { select: { bookId: true } } } } } } } },
      lineage: { include: { reviews: { orderBy: { sequence: 'desc' }, take: 50 } } } } });
  if (!data) throw denied();
  const { build, lineage } = data;
  const { dataset, ...source } = build.mapping.decision;
  const ledger = await selectedPackageLedger(tx, scope, { ...source, bookId: dataset.bookId });
  const request = readPackageRequest(build.request);
  const s = request.supplementaryInformation;
  const fx = s?.fxCashAssessment;
  // Drafts created before migration 044 have no persisted FX identities. Preserve their original review fences.
  let linkDigest = lineage?.linkDigest ?? dotnetJsonHash({ id, requestHash: build.requestHash });
  if (data.cashEvidence !== null) {
    const stored = storedCash.safeParse({ cashFlow: data.cashFlow, movements: lineage?.movements ?? [], evidence: data.cashEvidence });
    if (!stored.success) throw stale();
    const { evidence, cashFlow, movements } = stored.data;
    const derived = cashDigests({ id, clientId: scope.clientId, engagementId: scope.engagementId, actorId: build.actorId,
      generation: build.generation, currency: data.currency, calculationHash: data.calculationHash, createdAt: data.createdAt,
      cashFlow, movements, batchId: lineage?.batchId ?? null, ...evidence }, s);
    if (derived.effectDigest !== evidence.effectDigest || lineage && derived.linkDigest !== lineage.linkDigest) throw stale();
    linkDigest = derived.linkDigest;
  }
  const current = !!lineage && ledger?.batchId === lineage.batchId && ledger.sourceHash === lineage.sourceHash;
  const latest = lineage?.reviews[0];
  const movements = s?.cashFlowLines.length ?? 0;
  const complete = current && !!fx && lineage.unexplained === 0 && lineage.resolved === movements;
  const engagement = await tx.engagement.findFirst({ where: { id: scope.engagementId, firmId: scope.firmId,
    clientId: scope.clientId, state: { in: ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW'] },
    client: { status: { not: 'ARCHIVED' } }, holds: { none: { releasedAt: null } } }, select: { id: true } });
  const canReview = !!reviewerId && current && !!engagement && build.actorId !== reviewerId;
  const view = { financialPackageId: id, movements, resolvedMovements: current ? lineage.resolved : 0,
    sourceLinks: lineage?.sourceLinks ?? 0, currentSourceImportBatchId: ledger?.batchId ?? null,
    approved: complete && latest?.decision === 'APPROVED' && latest.linkDigest === linkDigest, canReview: canReview && !!fx,
    fxAssessmentState: fx?.state ?? null, fxAssessmentEvidenceReference: fx?.evidenceReference ?? null,
    fxAssessmentRationale: fx?.rationale ?? null, fxAssessmentMatchesEffects: !!fx,
    reviews: lineage?.reviews.map(r => ({ id: r.id, decision: r.decision, reason: r.reason, reviewedByUserId: r.actorId,
      reviewedAt: r.reviewedAt.toISOString(), sourceImportBatchId: lineage.batchId })) ?? [],
    linkDigest, latestReviewId: latest?.id ?? null };
  return { scope, view, request, currency: data.currency, complete, canReview, sequence: (latest?.sequence ?? 0) + 1 };
}

export async function packageReviewContext(actor: Actor, id: string, tx: Tx = db) {
  const { scope, view } = await inspect(tx, actor, id, false);
  return { scope, view };
}

// A current-period approval cannot qualify a package whose comparative review has been returned.
export async function queueCashApproved(actor: Actor, id: string) {
  const { scope, view, request, currency } = await inspect(db, actor, id, false);
  if (!view.approved || !request.supplementaryInformation?.comparative) return view.approved;
  try {
    const prior = await comparativeSource(db, scope, actor.userId, request, currency);
    return !!prior && (await cashFacts(db, prior.scope, prior.id, null)).view.approved;
  } catch (error) {
    // A missing sibling grant excludes this row without hiding unrelated review work.
    if (error instanceof UiError && error.getStatus() === 403) return false;
    throw error;
  }
}

export async function cashReview(actor: Actor, id: string) {
  const first = await packageReviewContext(actor, id);
  const last = await packageReviewContext(actor, id);
  if (JSON.stringify(first.view) !== JSON.stringify(last.view)) throw stale();
  return last.view;
}

export async function decideCashReview(actor: Actor, packageId: string, body: unknown) {
  const parsed = input.safeParse(body);
  if (!parsed.success || parsed.data.decision === 'RETURNED' && !parsed.data.reason)
    throw invalidPackage('Identify the reviewed links and latest decision. Give a reason for returning a draft.');
  const { requestId, decision, expectedPreviousReviewId: previousId, expectedLinkDigest: linkDigest } = parsed.data;
  const reason = parsed.data.reason ?? '';
  const requestHash = cashReviewIntentHash(decision, reason, linkDigest, previousId);
  const actorId = actor.userId;
  return db.$transaction(async tx => {
    const { scope, view, complete, canReview, sequence } = await inspect(tx, actor, packageId, true);
    const prior = await tx.packageCashReview.findUnique({ where: { packageId_requestId: { packageId, requestId } } });
    if (prior) {
      // Migration 042 stored a JS-specific digest. Retain exact replay without rewriting prior decisions.
      const legacy = dotnetJsonHash({ packageId, decision, reason, previousId, linkDigest });
      if (prior.actorId !== actorId || prior.previousId !== previousId ||
        (prior.requestHash !== requestHash && prior.requestHash !== legacy))
        throw new UiError(409, 'idempotency.conflict');
      return { value: prior.id };
    }
    if (!canReview) throw invalidPackage('Independent review of current accepted source links is required.');
    if (view.latestReviewId !== previousId || view.linkDigest !== linkDigest) throw stale();
    if (decision === 'APPROVED' && !complete) throw invalidPackage('Resolve all movements, cash events and FX evidence before approval.');
    const id = randomUUID();
    await tx.packageCashReview.create({ data: { id, actorId, requestId, requestHash, packageId, decision, reason, previousId, linkDigest, sequence } });
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'PACKAGE_CASH_' + decision,
      payload: { packageId, id, linkDigest, previousId } } });
    await requireStaffSession(tx, actor);
    if (!await hasCapability(tx, actorId, 'ADJUSTMENT_POST', scope) || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) throw denied();
    return { value: id };
  }, { timeout: 20000 });
}
