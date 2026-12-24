import { periodAdjustmentsSchema } from './period-adjustments.js';
import { createHash } from 'node:crypto';
import type { MaterialityAssessment, Prisma } from '../../generated/prisma/client.js';

import { planningSources } from '../fieldwork/public.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { periodAmount, periodHash, sourceView } from './period-materiality.js';
import { calculateMaterialitySchema } from '@auditsphere/contracts';
import { Decimal6 } from '../../platform/decimal6.js';
import { evaluatePracticalRounding, calculateMateriality, materialityInputHash, materialityPolicyVersion, roundingPolicyMessage, validateMateriality, type MaterialityRanges } from './materiality.js';
import { materialityRangesAt } from './audit-rules.js';

export function roundingHash(baseHash: string, parent: string, manager: string, rationale: string, te: string, sad: string) {
  return createHash('sha256').update(JSON.stringify(['materiality.rounding.v1', baseHash, parent, manager, rationale, te, sad])).digest('hex');
}

// Replay the recorded calculation for both new approvals and historical approvals in use.
function matchesPolicy(saved: MaterialityAssessment, datasetDigest: string, ranges: MaterialityRanges) {
  if (saved.policyVersion !== materialityPolicyVersion || !saved.rawPlanningMateriality || saved.sourceLineCount < 1) return false;
  const kind = saved.benchmarkKind;
  if (saved.periodAdjustments != null && (!saved.periodMappingId || kind !== 'PROFIT_BEFORE_TAX' ||
      !periodAdjustmentsSchema.safeParse(saved.periodAdjustments).success)) return false;
  const adjustments = calculateMaterialitySchema.shape.normalizationAdjustments.safeParse(saved.normalizationAdjustments ?? []);
  if (!adjustments.success || !adjustments.data || (adjustments.data.length && kind !== 'PROFIT_BEFORE_TAX') ||
      adjustments.data.some(item => item.approvedBy.toLowerCase() === saved.calculatedBy)) return false;
  const normalization = adjustments.data.map(item => ({ description: item.description, amount: Decimal6.from(item.amount) }));
  const benchmarkAmount = Decimal6.from(saved.benchmarkAmount.toFixed(6));
  const ratePercent = Decimal6.from(saved.ratePercent.toFixed(6));
  const performancePercent = Decimal6.from(saved.performancePercent.toFixed(6));
  const trivialPercent = Decimal6.from(saved.trivialPercent.toFixed(6));
  const planningMateriality = Decimal6.from(saved.planningMateriality.toFixed(6));
  if (!benchmarkAmount.isPositive() || validateMateriality(kind, ratePercent, performancePercent, trivialPercent, ranges) ||
      roundingPolicyMessage(Decimal6.percentOf(benchmarkAmount, ratePercent), planningMateriality)) return false;
  const figures = calculateMateriality(benchmarkAmount, saved.sourceLineCount, ratePercent, performancePercent, trivialPercent, planningMateriality);
  if (!saved.rawPlanningMateriality.equals(figures.rawPlanningMateriality.toFixed(6))) return false;
  const baseHash = saved.periodMappingId ? periodHash({ ...saved, periodAdjustments: periodAdjustmentsSchema.optional().parse(saved.periodAdjustments ?? undefined) }) : materialityInputHash({ mappingVersionId: saved.taxonomyVersionId, datasetDigest, kind,
      benchmarkAmount, normalization, rawPlanningMateriality: figures.rawPlanningMateriality, planningMateriality,
      ratePercent, performancePercent, trivialPercent });
  if (!saved.roundedFromId) return saved.inputHash === baseHash &&
    saved.tolerableError.equals(figures.tolerableError.toFixed(6)) && saved.sadThreshold.equals(figures.sadThreshold.toFixed(6));
  if (!saved.roundedBy || !saved.roundingRationale) return false;
  const computed = calculateMateriality(benchmarkAmount, saved.sourceLineCount, ratePercent, performancePercent, trivialPercent);
  const te = saved.tolerableError.toFixed(6);
  const sad = saved.sadThreshold.toFixed(6);
  const { adjustment } = evaluatePracticalRounding(computed, {
    planningMateriality, tolerableError: Decimal6.from(te), sadThreshold: Decimal6.from(sad),
  });
  return !!adjustment && saved.inputHash === roundingHash(baseHash, saved.roundedFromId, saved.roundedBy, saved.roundingRationale, te, sad);
}

// Historical authority is evaluated at the decision instant. A later grant cannot
// legitimize an earlier decision, and a later revocation does not invalidate it.
export async function hasMaterialityGrantAt(tx: Prisma.TransactionClient, scope: Pick<MaterialityAssessment, 'firmId' | 'clientId' | 'engagementId'>, userId: string, at: Date, capability: 'MATERIALITY_APPROVE' | 'MATERIALITY_MANAGE') {
  const { firmId, clientId, engagementId } = scope;
  return !!await tx.roleGrant.findFirst({
    where: {
      userId, firmId, capability, grantedAt: { lte: at },
      OR: [{ clientId: null, engagementId: null }, { clientId, engagementId: null }, { clientId, engagementId }],
      AND: [
        { OR: [{ revokedAt: null }, { revokedAt: { gte: at } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
      ],
    },
    select: { id: true },
  });
}

// Select the latest assessment before evaluating approval. A replacement draft suspends
// reliance on the previous thresholds even when the published balances did not change.
export const assessmentOrder = [{ calculatedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.MaterialityAssessmentOrderByWithRelationInput[];

export async function planningBasis(tx: Prisma.TransactionClient, engagementId: string) {
  const [assessment, publication] = await Promise.all([
    tx.materialityAssessment.findFirst({ where: { engagementId }, orderBy: assessmentOrder,
      include: { invalidation: { select: { id: true } } } }),
    tx.balancePublication.findFirst({ where: { engagementId }, orderBy: { sequence: 'desc' },
      include: { sourceImport: { select: { status: true } },
        mappingApproval: { select: { importId: true, taxonomyVersionId: true, rowCount: true } } } }),
  ]);
  const mapping = publication?.mappingApproval;
  const independent = assessment?.status === 'APPROVED' && !!assessment.approvedAt && !!assessment.approvedBy &&
    assessment.approvedBy !== assessment.calculatedBy && assessment.approvedBy !== assessment.roundedBy && !assessment.invalidation &&
    await hasMaterialityGrantAt(tx, assessment, assessment.approvedBy, assessment.approvedAt, 'MATERIALITY_APPROVE') &&
    ((assessment.periodAdjustments == null && (!Array.isArray(assessment.normalizationAdjustments) || !assessment.normalizationAdjustments.length)) ||
      !!await partnerAssignmentAt(tx, { firmId: assessment.firmId, clientId: assessment.clientId, engagementId },
        assessment.approvedBy, assessment.approvedAt));
  // The firm's rules when the calculation was made. A later change does not reopen it.
  const ranges = assessment && await materialityRangesAt(tx, assessment.firmId, engagementId, assessment.calculatedAt);
  if (assessment?.periodMappingId) {
    const { firmId, clientId, explicitContext, periodMappingId, calculatedBy } = assessment;
    const { selected } = await planningSources(tx, { firmId, clientId, engagementId }, calculatedBy,
      explicitContext ? periodMappingId : undefined, 'replay');
    const source = sourceView(selected);
    const option = source?.options.find(o => o.kind === assessment.benchmarkKind);
    const policyCurrent = matchesPolicy(assessment, assessment.datasetDigest!, ranges!);
    const current = policyCurrent && !!source && source.mappingVersionId === periodMappingId &&
      source.mappingVersion === assessment.mappingVersion && source.datasetId === assessment.datasetId &&
      source.datasetDigest === assessment.datasetDigest && source.currency === assessment.currency &&
      selected?.taxonomyId === assessment.taxonomyVersionId && option?.lineCount === assessment.sourceLineCount &&
      periodAmount(option.amount, assessment.benchmarkKind, periodAdjustmentsSchema.optional().parse(assessment.periodAdjustments ?? undefined))?.toFixed(6) === assessment.benchmarkAmount.toFixed(6);
    return { assessment, publication: null, periodSource: current ? selected : null, independent, policyCurrent, current, ready: independent && current };
  }
  const matched = !!assessment && !!publication && publication.id === assessment.publicationId &&
    publication.sourceImport.status === 'FINALIZED' && publication.currency === assessment.currency &&
    mapping?.importId === publication.importId && mapping.taxonomyVersionId === assessment.taxonomyVersionId &&
    mapping.rowCount === publication.rowCount && publication.rowCount > 0;
  const totals = matched ? await tx.publishedBalanceRow.aggregate({ where: { publicationId: publication.id },
    _count: true, _sum: { current: true } }) : null;
  const policyCurrent = !!assessment && !!publication && matchesPolicy(assessment, publication.digest, ranges!);
  const current = policyCurrent && !!publication && !!totals && totals._count === publication.rowCount && totals._sum.current?.isZero() === true;
  return { assessment, publication, periodSource: null, independent, policyCurrent, current, ready: independent && current };
}
