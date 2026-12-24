import { periodAdjustmentsSchema } from './period-adjustments.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { periodHash } from './period-materiality.js';
import { materialityRangesAt } from './audit-rules.js';
import { requireAuditWorkOpen } from './compliance-archive-deadline.js';
import { isAuditManagerAt } from '../practice/public.js';
import { assessmentOrder, hasMaterialityGrantAt, planningBasis, roundingHash } from './planning-basis.js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { hasCapability, requireCapability, type Scope } from '../../platform/authorization.js';
import { withUnitOfWork, type UnitOfWork } from '../../platform/unit-of-work.js';
import { roundMaterialitySchema, calculateMaterialitySchema, approveMaterialitySchema } from '@auditsphere/contracts';
import type { PaginationQuery } from '@auditsphere/contracts';
import { evaluatePracticalRounding, calculateMateriality, deriveBenchmark, materialityInputHash, materialityPolicyVersion, roundingPolicyMessage, validateMateriality, type MappedBenchmarkLine, type NormalizationAdjustment } from './materiality.js';

/**
 * Persisted planning materiality bound to an exact published accounting version and taxonomy.
 *
 * The calculator is pure; this records its inputs and result so an approval binds a version, a new
 * accepted balance version makes a prior assessment stale, and the calculator cannot approve their
 * own assessment (segregation of duties).
 */
const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');
const firmScope = (engagement: { firmId: string; clientId: string; id: string }): Scope => ({ firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id });

/** Builds the benchmark lines from one published version using the taxonomy recorded at publication. */
async function publishedBenchmarkLines(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], publicationId: string, mappingApprovalId: string | null) {
  if (!mappingApprovalId) throw new ConflictException('This published version does not record the mapping approval it bound');
  const approval = await tx.mappingApproval.findUnique({ where: { id: mappingApprovalId }, include: { taxonomyVersion: { include: { lines: true } } } });
  if (!approval) throw new ConflictException('The recorded mapping approval is missing');
  const sections = new Map(approval.taxonomyVersion.lines.map((line) => [line.code, line.statementSection]));
  const rows = await tx.publishedBalanceRow.findMany({ where: { publicationId }, orderBy: { position: 'asc' } });
  const lines: MappedBenchmarkLine[] = rows.map((row) => {
    const statementSection = sections.get(row.fsli);
    if (!statementSection) throw new ConflictException(`Published line '${row.fsli}' is not in ${approval.taxonomyVersion.name} v${approval.taxonomyVersion.version}`);
    return { sourceAccountCode: row.code, destinationCode: row.fsli, statementSection, amount: Decimal6.from(row.current.toString()) };
  });
  return { approval, lines };
}

export async function calculateMaterialityAssessment(actorId: string, engagementId: string, input: unknown, unitOfWork?: UnitOfWork) {
  const parsed = calculateMaterialitySchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  const hash = digestOf(JSON.stringify({ engagementId, body }));
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    await requireCapability(tx, actorId, 'MATERIALITY_MANAGE', firmScope(engagement));
    const receipt = await tx.commandReceipt.findUnique({ where: { key: body.idempotencyKey } });
    if (receipt) {
      if (receipt.hash !== hash || receipt.actorId !== actorId || receipt.engagementId !== engagementId) throw new ConflictException('Idempotency key reused');
      return receipt.result;
    }
    requireAuditWorkOpen(engagement.state);
    const publication = await tx.balancePublication.findFirst({ where: { engagementId }, orderBy: { sequence: 'desc' } });
    if (!publication) throw new ConflictException('Publish an accepted balance version before calculating materiality');
    // D18: a superseded version cannot carry a new assessment.
    const source = await tx.tbImport.findUnique({ where: { id: publication.importId }, select: { status: true } });
    if (source?.status === 'SUPERSEDED') throw new ConflictException('The latest balance version was superseded; publish the active trial balance before calculating materiality');
    const { approval, lines } = await publishedBenchmarkLines(tx, publication.id, publication.mappingApprovalId);
    const ratePercent = Decimal6.from(body.ratePercent);
    const performancePercent = Decimal6.from(body.performancePercent);
    const trivialPercent = Decimal6.from(body.trivialPercent);
    const policyMessage = validateMateriality(body.benchmarkKind, ratePercent, performancePercent, trivialPercent, await materialityRangesAt(tx, engagement.firmId, engagementId, new Date()));
    if (policyMessage) throw new BadRequestException(policyMessage);
    // D19: normalization is recorded per adjustment, for profit before tax only, and approved by someone other than the calculator.
    const adjustments = body.normalizationAdjustments ?? [];
    if (adjustments.length > 0 && body.benchmarkKind !== 'PROFIT_BEFORE_TAX') throw new BadRequestException('Only profit before tax can be normalized');
    for (const adjustment of adjustments) {
      if (adjustment.approvedBy.toLowerCase() === actorId.toLowerCase()) throw new ForbiddenException(`The calculator cannot approve the adjustment "${adjustment.description}"`);
      if (!(await hasCapability(tx, adjustment.approvedBy, 'MATERIALITY_APPROVE', firmScope(engagement)))) {
        throw new BadRequestException(`The approver of "${adjustment.description}" does not hold materiality approval authority on this engagement`);
      }
    }
    const normalization: Array<NormalizationAdjustment & { reason: string; approvedBy: string }> = adjustments.map((adjustment) => ({
      description: adjustment.description, amount: Decimal6.from(adjustment.amount), reason: adjustment.reason, approvedBy: adjustment.approvedBy,
    }));
    const derived = deriveBenchmark(body.benchmarkKind, lines, normalization);
    if (!derived) throw new ConflictException('The requested benchmark is not available from the published balances');
    if (!derived.amount.isPositive()) throw new BadRequestException('The benchmark is not positive after normalization; a loss benchmark fails closed');
    const roundedPlanningMateriality = body.roundedPlanningMateriality ? Decimal6.from(body.roundedPlanningMateriality) : undefined;
    if (roundedPlanningMateriality) {
      const problem = roundingPolicyMessage(Decimal6.percentOf(derived.amount, ratePercent), roundedPlanningMateriality);
      if (problem) throw new BadRequestException(problem);
    }
    const figures = calculateMateriality(derived.amount, derived.lineCount, ratePercent, performancePercent, trivialPercent, roundedPlanningMateriality);
    const inputHash = materialityInputHash({
      mappingVersionId: approval.taxonomyVersionId, datasetDigest: publication.digest, kind: body.benchmarkKind,
      benchmarkAmount: figures.benchmarkAmount, normalization, rawPlanningMateriality: figures.rawPlanningMateriality,
      planningMateriality: figures.planningMateriality, ratePercent, performancePercent, trivialPercent,
    });
    // PostgreSQL now() is transaction-start time. A calculation queued behind a rounding
    // command must still become the newest assessment once it acquires the engagement lock.
    const head = await tx.materialityAssessment.findFirst({ where: { engagementId }, orderBy: assessmentOrder, select: { calculatedAt: true } });
    const assessment = await tx.materialityAssessment.create({ data: {
      calculatedAt: new Date(Math.max(Date.now(), (head?.calculatedAt.getTime() ?? 0) + 1)),
      firmId: engagement.firmId, clientId: engagement.clientId, engagementId,
      publicationId: publication.id, taxonomyVersionId: approval.taxonomyVersionId,
      benchmarkKind: body.benchmarkKind, destinationCode: null, sourceLineCount: figures.sourceLineCount, currency: publication.currency,
      benchmarkAmount: figures.benchmarkAmount.toFixed(6), rawPlanningMateriality: figures.rawPlanningMateriality.toFixed(6),
      planningMateriality: figures.planningMateriality.toFixed(6),
      tolerableError: figures.tolerableError.toFixed(6), sadThreshold: figures.sadThreshold.toFixed(6),
      ratePercent: ratePercent.toFixed(6), performancePercent: performancePercent.toFixed(6), trivialPercent: trivialPercent.toFixed(6),
      policyVersion: materialityPolicyVersion, inputHash, calculatedBy: actorId,
      ...(normalization.length > 0 ? { normalizationAdjustments: normalization.map((adjustment) => ({ description: adjustment.description, amount: adjustment.amount.toFixed(6), reason: adjustment.reason, approvedBy: adjustment.approvedBy })) } : {}),
    } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'MATERIALITY_CALCULATED', payload: { assessmentId: assessment.id, benchmarkKind: body.benchmarkKind, publicationId: publication.id, inputHash } } });
    const result = {
      assessmentId: assessment.id, status: 'DRAFT', benchmarkKind: body.benchmarkKind, currency: publication.currency,
      benchmarkAmount: figures.benchmarkAmount.toFixed(6), rawPlanningMateriality: figures.rawPlanningMateriality.toFixed(6),
      planningMateriality: figures.planningMateriality.toFixed(6),
      tolerableError: figures.tolerableError.toFixed(6), sadThreshold: figures.sadThreshold.toFixed(6),
      inputHash, publicationId: publication.id, publicationSequence: publication.sequence,
    };
    await tx.commandReceipt.create({ data: { key: body.idempotencyKey, engagementId, actorId, hash, result } });
    return result;
  });
}

export async function approveMaterialityAssessment(actorId: string, engagementId: string, assessmentId: string, input: unknown, unitOfWork?: UnitOfWork, source: 'publication' | 'planning' = 'publication') {
  const parsed = approveMaterialitySchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  const hash = digestOf(JSON.stringify({ engagementId, assessmentId, body }));
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    await requireCapability(tx, actorId, 'MATERIALITY_APPROVE', firmScope(engagement));
    if (source === 'publication' && await tx.materialityAssessment.findFirst({
      where: { id: assessmentId, engagementId, periodMappingId: { not: null } }, select: { id: true },
    })) throw new ConflictException('Review the period assessment through the audit plan');
    const receipt = await tx.commandReceipt.findUnique({ where: { key: body.idempotencyKey } });
    if (receipt) {
      if (receipt.hash !== hash || receipt.actorId !== actorId || receipt.engagementId !== engagementId) throw new ConflictException('Idempotency key reused');
      return receipt.result;
    }
    requireAuditWorkOpen(engagement.state);
    const assessment = await tx.materialityAssessment.findFirst({ where: { id: assessmentId, engagementId } });
    if (!assessment) throw new NotFoundException('Materiality assessment not found');
    if (assessment.status !== 'DRAFT') throw new ConflictException('Only a draft materiality assessment can be approved');
    if (assessment.calculatedBy === actorId.toLowerCase()) throw new ForbiddenException('The calculator cannot approve their own materiality assessment');
    const normalized = assessment.periodAdjustments != null || Array.isArray(assessment.normalizationAdjustments) && assessment.normalizationAdjustments.length > 0;
    if ((assessment.periodMappingId || assessment.roundedFromId || normalized) && (!['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state) ||
        (normalized && await tx.client.count({ where: { id: engagement.clientId, firmId: engagement.firmId, status: 'ARCHIVED' } })) ||
        await tx.engagementHold.count({ where: { ...firmScope(engagement), releasedAt: null } })))
      throw new ConflictException('The engagement is not open for planning');
    if (assessment.roundedBy === actorId.toLowerCase()) throw new ForbiddenException("The manager cannot approve their own rounding decision");
    const { assessment: newest, publication: latest, policyCurrent, current } = await planningBasis(tx, engagementId);
    if (assessment.publicationId && (!latest || latest.id !== assessment.publicationId)) throw new ConflictException('A newer accepted balance version exists; recalculate materiality before approving');
    if (latest?.sourceImport.status === 'SUPERSEDED') throw new ConflictException('The balance version this assessment cites was superseded; recalculate on the active version');
    if (newest?.id !== assessmentId) throw new ConflictException('A newer materiality calculation exists; review the latest assessment');
    if (!policyCurrent) throw new ConflictException('The saved materiality inputs or thresholds do not reconcile to the current policy; recalculate before approval');
    if (!current) throw new ConflictException('The mapped balances or currency no longer match the assessment');
    const approvedAt = new Date();
    if (!await hasMaterialityGrantAt(tx, assessment, actorId, approvedAt, 'MATERIALITY_APPROVE')) throw new ForbiddenException('Materiality approval authority is not valid at the decision time');
    // The recorded source approver is not proof that the authenticated signer is the engagement Partner.
    const assignment = normalized ? await partnerAssignmentAt(tx, firmScope(engagement), actorId, approvedAt) : null;
    if (normalized && !assignment) throw new ForbiddenException('Normalised profit requires an active Engagement Partner assignment.');
    const evidence = assignment ? {
      partnerAssignmentId: assignment.id,
      normalizationDigest: digestOf(JSON.stringify(assessment.periodAdjustments != null ? periodAdjustmentsSchema.parse(assessment.periodAdjustments) : calculateMaterialitySchema.shape.normalizationAdjustments.parse(assessment.normalizationAdjustments))),
    } : {};
    const changed = await tx.materialityAssessment.updateMany({ where: { id: assessmentId, status: 'DRAFT' }, data: { status: 'APPROVED', approvedBy: actorId, approvedAt } });
    if (changed.count !== 1) throw new ConflictException('Materiality assessment changed; reload before approving');
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'MATERIALITY_APPROVED', payload: { assessmentId, publicationId: assessment.publicationId, periodMappingId: assessment.periodMappingId, inputHash: assessment.inputHash, ...evidence } } });
    const result = { assessmentId, status: 'APPROVED', publicationId: assessment.publicationId, inputHash: assessment.inputHash };
    await tx.commandReceipt.create({ data: { key: body.idempotencyKey, engagementId, actorId, hash, result } });
    return result;
  });
}

export async function latestMaterialityAssessment(engagementId: string) {
  const { assessment, publication: latest, current } = await planningBasis(db, engagementId);
  if (!assessment) throw new NotFoundException('No materiality assessment has been calculated for this engagement');
  if (!assessment.publicationId) throw new ConflictException('The current assessment belongs to a reporting period. Review the audit plan.');
  const decimal = (value: { toFixed: (n: number) => string }) => value.toFixed(6);
  return {
    ...assessment, publicationId: assessment.publicationId,
    benchmarkAmount: decimal(assessment.benchmarkAmount), planningMateriality: decimal(assessment.planningMateriality),
    tolerableError: decimal(assessment.tolerableError), sadThreshold: decimal(assessment.sadThreshold),
    stale: !current,
    invalidated: assessment.invalidation !== null,
    currentPublicationId: latest?.id ?? null,
  };
}

export async function listMaterialityAssessments(engagementId: string, page: PaginationQuery = { offset: 0, limit: 50 }) {
  const assessments = await db.materialityAssessment.findMany({ where: { engagementId, publicationId: { not: null } }, orderBy: assessmentOrder, skip: page.offset, take: page.limit, include: { invalidation: { select: { id: true } } } });
  const head = await planningBasis(db, engagementId);
  return assessments.map((assessment) => ({ ...assessment, publicationId: assessment.publicationId!, stale: !head.current || head.assessment?.id !== assessment.id, invalidated: assessment.invalidation !== null }));
}

export async function roundMaterialityAssessment(actorId: string, engagementId: string, assessmentId: string, input: unknown, unitOfWork?: UnitOfWork, source: 'publication' | 'planning' = 'publication') {
  const parsed = roundMaterialitySchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  const hash = digestOf(JSON.stringify({ action: 'MATERIALITY_ROUNDED', engagementId, assessmentId, body }));
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    const scope = firmScope(engagement);
    const manager = actorId.toLowerCase();
    const authorize = async () => {
      await requireCapability(tx, manager, 'MATERIALITY_MANAGE', scope);
      const now = new Date();
      if (!await hasMaterialityGrantAt(tx, scope, manager, now, 'MATERIALITY_MANAGE'))
        throw new ForbiddenException('Materiality authority is not valid at the decision time');
      if (!await isAuditManagerAt(tx, engagement.firmId, manager, now))
        throw new ForbiddenException('Practical rounding requires an active audit manager grade');
    };
    await authorize();
    if (source === 'publication' && await tx.materialityAssessment.findFirst({
      where: { id: assessmentId, engagementId, periodMappingId: { not: null } }, select: { id: true },
    })) throw new ConflictException('Review the period assessment through the audit plan');
    const receipt = await tx.commandReceipt.findUnique({ where: { key: body.idempotencyKey } });
    if (receipt) {
      if (receipt.hash !== hash || receipt.actorId !== manager || receipt.engagementId !== engagementId) throw new ConflictException('Idempotency key reused');
      return receipt.result;
    }
    if (!['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state) ||
        await tx.engagementHold.count({ where: { ...scope, releasedAt: null } }))
      throw new ConflictException('The engagement is not open for planning');
    const { assessment: prior, publication, current } = await planningBasis(tx, engagementId);
    if (!prior || prior.id !== assessmentId || (!publication && !prior.periodMappingId) || !current || prior.invalidation)
      throw new ConflictException('Round only the current materiality calculation');
    if (prior.status !== 'DRAFT') throw new ConflictException('Only a draft can be rounded');
    const ratePercent = Decimal6.from(prior.ratePercent.toFixed(6));
    const performancePercent = Decimal6.from(prior.performancePercent.toFixed(6));
    const trivialPercent = Decimal6.from(prior.trivialPercent.toFixed(6));
    const computed = calculateMateriality(Decimal6.from(prior.benchmarkAmount.toFixed(6)), prior.sourceLineCount, ratePercent, performancePercent, trivialPercent);
    const { adjustment, error } = evaluatePracticalRounding(computed, {
      planningMateriality: Decimal6.from(body.planningMateriality), tolerableError: Decimal6.from(body.tolerableError), sadThreshold: Decimal6.from(body.sadThreshold),
    });
    if (!adjustment) throw new BadRequestException(error);
    const normalization = calculateMaterialitySchema.shape.normalizationAdjustments.parse(prior.normalizationAdjustments ?? []) ?? [];
    const baseHash = prior.periodMappingId ? periodHash({ ...prior, periodAdjustments: periodAdjustmentsSchema.optional().parse(prior.periodAdjustments ?? undefined), planningMateriality: adjustment.planningMateriality }) : materialityInputHash({
      mappingVersionId: prior.taxonomyVersionId, datasetDigest: publication!.digest, kind: prior.benchmarkKind,
      benchmarkAmount: computed.benchmarkAmount, rawPlanningMateriality: computed.rawPlanningMateriality,
      planningMateriality: adjustment.planningMateriality, ratePercent, performancePercent, trivialPercent,
      normalization: normalization.map(item => ({ description: item.description, amount: Decimal6.from(item.amount) })),
    });
    const planningMateriality = adjustment.planningMateriality.toFixed(6);
    const tolerableError = adjustment.tolerableError.toFixed(6);
    const sadThreshold = adjustment.sadThreshold.toFixed(6);
    const inputHash = roundingHash(baseHash, prior.id, manager, body.rationale, tolerableError, sadThreshold);
    const effective = await tx.materialityAssessment.create({ data: {
      ...scope, publicationId: prior.publicationId, taxonomyVersionId: prior.taxonomyVersionId,
      periodMappingId: prior.periodMappingId, mappingVersion: prior.mappingVersion, datasetId: prior.datasetId,
      datasetDigest: prior.datasetDigest, explicitContext: prior.explicitContext, benchmarkRationale: prior.benchmarkRationale,
      qualitativeConsiderations: prior.qualitativeConsiderations,
      benchmarkKind: prior.benchmarkKind, destinationCode: prior.destinationCode, sourceLineCount: prior.sourceLineCount,
      currency: prior.currency, benchmarkAmount: prior.benchmarkAmount, rawPlanningMateriality: prior.rawPlanningMateriality,
      ratePercent: prior.ratePercent, performancePercent: prior.performancePercent, trivialPercent: prior.trivialPercent,
      ...(prior.periodAdjustments != null && { periodAdjustments: periodAdjustmentsSchema.parse(prior.periodAdjustments) }),
      ...(normalization.length ? { normalizationAdjustments: normalization } : {}),
      policyVersion: prior.policyVersion, calculatedBy: prior.calculatedBy,
      calculatedAt: new Date(Math.max(Date.now(), prior.calculatedAt.getTime() + 1)),
      roundedFromId: prior.id, roundedBy: manager, roundingRationale: body.rationale,
      planningMateriality, tolerableError, sadThreshold, inputHash,
    } });
    const result = {
      assessmentId: effective.id, status: 'DRAFT', benchmarkKind: effective.benchmarkKind, currency: effective.currency,
      benchmarkAmount: effective.benchmarkAmount.toFixed(6), rawPlanningMateriality: computed.planningMateriality.toFixed(6),
      planningMateriality, tolerableError, sadThreshold, inputHash, ...(publication ? { publicationId: publication.id, publicationSequence: publication.sequence }
        : { periodMappingId: prior.periodMappingId, datasetId: prior.datasetId }),
    };
    await tx.auditEvent.create({ data: { engagementId, actorId: manager, action: 'MATERIALITY_ROUNDED', payload: {
      ...result, roundedFromId: prior.id, rationale: body.rationale, policyVersion: prior.policyVersion,
      computedTolerableError: computed.tolerableError.toFixed(6), computedSadThreshold: computed.sadThreshold.toFixed(6),
      planningDeltaPercent: adjustment.planningDeltaPercent, tolerableDeltaPercent: adjustment.tolerableDeltaPercent, sadDeltaPercent: adjustment.sadDeltaPercent,
    } } });
    await tx.commandReceipt.create({ data: { key: body.idempotencyKey, engagementId, actorId: manager, hash, result } });
    await authorize();
    return result;
  });
}
