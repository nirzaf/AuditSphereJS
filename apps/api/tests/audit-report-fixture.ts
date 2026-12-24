import { randomUUID } from 'node:crypto';
import { driveWorkprogram } from '../../../tests/integration/workprogram.js';
import { recordEqrApplicability } from '../../../tests/integration/eqr.js';
import { seedManagementEvidence } from './management-evidence.js';
import type { YearlyClient } from './yearly-engagement-fixture.js';

/** Records the opinion on an audit, with everything in place that comes before the Partner signs the report. */
export async function readyForReport({ server, db, firmId, clientId: client, partner, colleague }: YearlyClient, engagementId: string) {
  const clientId = client(), scope = { firmId, clientId, engagementId }, { Decimal6 } = server;
  await db.user.create({ data: { id: randomUUID(), email: 'riley@pat.example', displayName: 'Riley Reviewer', role: 'REVIEWER' } });
  const { id: reviewerId } = await db.user.findUniqueOrThrow({ where: { email: 'riley@pat.example' } });
  await db.membership.create({ data: { userId: reviewerId, ...scope, role: 'REVIEWER' } });
  await db.roleGrant.createMany({ data: [...['LIFECYCLE_COMMAND', 'MATERIALITY_APPROVE', 'REVIEW_RESOLVE'].map(capability => [partner.id, capability] as const),
    ...['ENGAGEMENT_READ', 'LIFECYCLE_COMMAND', 'REVIEW_RAISE'].map(capability => [reviewerId, capability] as const)]
    .map(([userId, capability]) => ({ userId, capability, ...scope, grantedBy: colleague.id, grantedAt: new Date(Date.now() - 60_000), reason: 'audit team' })) });
  await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: partner.id, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: colleague.id } });
  const document = await db.document.create({ data: { engagementId, key: 'balance/tb.csv', sha256: 'a'.repeat(64), filename: 'tb.csv' } });
  const imported = await db.tbImport.create({ data: { ...scope, documentId: document.id, sha256: 'a'.repeat(64), status: 'FINALIZED', rowCount: 2 } });
  const taxonomy = await db.taxonomyVersion.create({ data: { firmId, name: 'STE', version: 1, status: 'APPROVED', createdBy: reviewerId, approvedBy: partner.id, approvedAt: new Date() } });
  const mapping = await db.mappingApproval.create({ data: { ...scope, importId: imported.id, taxonomyVersionId: taxonomy.id, digest: 'b'.repeat(64), rowCount: 2, approvedBy: reviewerId } });
  const publication = await db.balancePublication.create({ data: { ...scope, importId: imported.id, sequence: 1, currency: 'QAR', rowCount: 2, digest: 'b'.repeat(64), publishedBy: reviewerId, mappingApprovalId: mapping.id,
    rows: { create: [{ position: 0, code: '100', name: 'Cash', fsli: 'Cash', current: '2000000', prior: '0' }, { position: 1, code: '400', name: 'Revenue', fsli: 'Revenue', current: '-2000000', prior: '0' }] } } });
  const amount = (value: string) => Decimal6.from(value);
  await db.materialityAssessment.create({ data: { ...scope, publicationId: publication.id, taxonomyVersionId: taxonomy.id, benchmarkKind: 'REVENUE', sourceLineCount: 1, currency: 'QAR',
    benchmarkAmount: '2000000', planningMateriality: '20000', tolerableError: '15000', sadThreshold: '1000', ratePercent: '1', performancePercent: '75', trivialPercent: '5',
    calculatedAt: new Date(Date.now() - 10_000), rawPlanningMateriality: '20000', policyVersion: server.materialityPolicyVersion, status: 'APPROVED',
    inputHash: server.materialityInputHash({ mappingVersionId: taxonomy.id, datasetDigest: 'b'.repeat(64), kind: 'REVENUE', benchmarkAmount: amount('2000000'), normalization: [],
      rawPlanningMateriality: amount('20000'), planningMateriality: amount('20000'), ratePercent: amount('1'), performancePercent: amount('75'), trivialPercent: amount('5') }),
    calculatedBy: reviewerId, approvedBy: partner.id, approvedAt: new Date(Date.now() - 5_000) } });
  await db.engagement.update({ where: { id: engagementId }, data: { state: 'PARTNER_APPROVAL' } });
  await driveWorkprogram(server, { engagementId, preparerId: reviewerId, reviewerId: partner.id, through: 'POST_SIGNING_BEFORE_RELEASE' });
  const opinion = await server.recordAuditOpinion(partner.id, engagementId, { opinionType: 'UNMODIFIED', basisOfOpinion: 'The financial statements present fairly in all material respects.' });
  await recordEqrApplicability(server, { engagementId, partnerId: partner.id });
  await seedManagementEvidence(db, scope, { partnerId: partner.id, reviewerId, preparerId: colleague.id });
  return opinion;
}
