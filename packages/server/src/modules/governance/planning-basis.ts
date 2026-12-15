import type { Prisma } from '../../generated/prisma/client.js';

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
    assessment.approvedBy !== assessment.calculatedBy && !assessment.invalidation;
  const matched = !!assessment && !!publication && publication.id === assessment.publicationId &&
    publication.sourceImport.status === 'FINALIZED' && publication.currency === assessment.currency &&
    mapping?.importId === publication.importId && mapping.taxonomyVersionId === assessment.taxonomyVersionId &&
    mapping.rowCount === publication.rowCount && publication.rowCount > 0;
  const totals = matched ? await tx.publishedBalanceRow.aggregate({ where: { publicationId: publication.id },
    _count: true, _sum: { current: true } }) : null;
  const current = !!publication && !!totals && totals._count === publication.rowCount && totals._sum.current?.isZero() === true;
  return { assessment, publication, independent, current, ready: independent && current };
}
