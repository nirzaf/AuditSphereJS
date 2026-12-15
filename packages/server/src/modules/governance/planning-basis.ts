import type { MaterialityAssessment, Prisma } from '../../generated/prisma/client.js';

import { calculateMaterialitySchema } from '@auditsphere/contracts';
import { Decimal6 } from '../../platform/decimal6.js';
import { calculateMateriality, materialityInputHash, materialityPolicyVersion, roundingPolicyMessage, validateMateriality } from './materiality.js';

// Replay the recorded calculation for both new approvals and historical approvals in use.
function matchesPolicy(saved: MaterialityAssessment, datasetDigest: string) {
  if (saved.policyVersion !== materialityPolicyVersion || !saved.rawPlanningMateriality || saved.sourceLineCount < 1) return false;
  const kind = saved.benchmarkKind;
  const adjustments = calculateMaterialitySchema.shape.normalizationAdjustments.safeParse(saved.normalizationAdjustments ?? []);
  if (!adjustments.success || !adjustments.data || (adjustments.data.length && kind !== 'PROFIT_BEFORE_TAX') ||
      adjustments.data.some(item => item.approvedBy.toLowerCase() === saved.calculatedBy)) return false;
  const normalization = adjustments.data.map(item => ({ description: item.description, amount: Decimal6.from(item.amount) }));
  const benchmarkAmount = Decimal6.from(saved.benchmarkAmount.toFixed(6));
  const ratePercent = Decimal6.from(saved.ratePercent.toFixed(6));
  const performancePercent = Decimal6.from(saved.performancePercent.toFixed(6));
  const trivialPercent = Decimal6.from(saved.trivialPercent.toFixed(6));
  const planningMateriality = Decimal6.from(saved.planningMateriality.toFixed(6));
  if (!benchmarkAmount.isPositive() || validateMateriality(kind, ratePercent, performancePercent, trivialPercent) ||
      roundingPolicyMessage(Decimal6.percentOf(benchmarkAmount, ratePercent), planningMateriality)) return false;
  const figures = calculateMateriality(benchmarkAmount, saved.sourceLineCount, ratePercent, performancePercent, trivialPercent, planningMateriality);
  return saved.rawPlanningMateriality.equals(figures.rawPlanningMateriality.toFixed(6)) &&
    saved.tolerableError.equals(figures.tolerableError.toFixed(6)) && saved.sadThreshold.equals(figures.sadThreshold.toFixed(6)) &&
    saved.inputHash === materialityInputHash({ mappingVersionId: saved.taxonomyVersionId, datasetDigest, kind,
      benchmarkAmount, normalization, rawPlanningMateriality: figures.rawPlanningMateriality, planningMateriality,
      ratePercent, performancePercent, trivialPercent });
}

// Historical authority is evaluated at the decision instant. A later grant cannot
// legitimize an earlier decision, and a later revocation does not invalidate it.
export async function hasApprovalGrantAt(tx: Prisma.TransactionClient, scope: Pick<MaterialityAssessment, 'firmId' | 'clientId' | 'engagementId'>, userId: string, at: Date) {
  const { firmId, clientId, engagementId } = scope;
  return !!await tx.roleGrant.findFirst({
    where: {
      userId, firmId, capability: 'MATERIALITY_APPROVE', grantedAt: { lte: at },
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
    assessment.approvedBy !== assessment.calculatedBy && !assessment.invalidation &&
    await hasApprovalGrantAt(tx, assessment, assessment.approvedBy, assessment.approvedAt);
  const matched = !!assessment && !!publication && publication.id === assessment.publicationId &&
    publication.sourceImport.status === 'FINALIZED' && publication.currency === assessment.currency &&
    mapping?.importId === publication.importId && mapping.taxonomyVersionId === assessment.taxonomyVersionId &&
    mapping.rowCount === publication.rowCount && publication.rowCount > 0;
  const totals = matched ? await tx.publishedBalanceRow.aggregate({ where: { publicationId: publication.id },
    _count: true, _sum: { current: true } }) : null;
  const policyCurrent = !!assessment && !!publication && matchesPolicy(assessment, publication.digest);
  const current = policyCurrent && !!publication && !!totals && totals._count === publication.rowCount && totals._sum.current?.isZero() === true;
  return { assessment, publication, independent, policyCurrent, current, ready: independent && current };
}
