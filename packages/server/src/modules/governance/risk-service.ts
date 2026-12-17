import { z } from 'zod';
import { planningTeam } from './planning-team.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { validRiskClearance } from './risk-clearance-evidence.js';
import { planningBasis } from './planning-basis.js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { planningCapability, requireCapability, type Scope } from '../../platform/authorization.js';
import { withUnitOfWork, lockForUpdate, type UnitOfWork, type TransactionClient as Tx } from '../../platform/unit-of-work.js';
import { assessRiskSchema, assignRiskOwnerSchema, clearRiskSchema, createRiskSchema } from '@auditsphere/contracts';
import type { PaginationQuery } from '@auditsphere/contracts';
import { minimumRiskOwnerRank, riskBand, reviewedRiskRuleVersion, riskBandRuleVersion } from './materiality.js';

/** Staffing ranks used for the band's minimum-owner rule. */
export const riskStaffingRanks: Record<string, number> = { StaffAssociate: 1, SeniorAuditor: 2, AuditManager: 3, EngagementPartner: 4 };

// Map effective practice grades to the minimum responsibility level they meet.
export function riskOwnerLevel(grade?: string) {
  switch (grade) {
    case 'ENGAGEMENT_PARTNER': return 'EngagementPartner';
    case 'AUDIT_MANAGER': return 'AuditManager';
    case 'AUDIT_SUPERVISOR': case 'AUDIT_SENIOR': return 'SeniorAuditor';
    case 'AUDIT_ASSOCIATE': case 'AUDIT_JUNIOR': return 'StaffAssociate';
    default: return null;
  }
}

/**
 * Engagement risk register with an append-only band-assessment series and mandatory Partner
 * clearance of red bands. The band is always derived from the recorded inputs; the database
 * independently rejects a stored band that does not follow from them.
 *
 * The current assessment is the one with the greatest assessedAt. Ties (the same millisecond) are
 * broken by id, not by insertion order; a future sequence column would remove that ambiguity.
 */
const firmScope = (engagement: { firmId: string; clientId: string; id: string }): Scope => ({ firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id });

async function loadEngagement(engagementId: string) {
  const engagement = await db.engagement.findUnique({ where: { id: engagementId } });
  if (!engagement) throw new NotFoundException('Engagement not found');
  return engagement;
}

const currentOrder = [{ assessedAt: 'desc' as const }, { id: 'desc' as const }];

const narrative = z.string().trim().min(1).max(4000);
export const identifiedRisk = z.strictObject({
  area: z.string().trim().min(1).max(200), assertion: z.string().trim().min(1).max(100),
  description: narrative, drivers: narrative, significanceDecision: z.enum(['NORMAL', 'SIGNIFICANT']),
  response: narrative, controlsConsidered: z.string().trim().max(4000).nullable().transform(value => value || null),
});

export async function identifyRisk(unit: UnitOfWork, scope: Scope, actorId: string, input: z.infer<typeof identifiedRisk>) {
  const tx = unit.client;
  await requireCapability(tx, actorId, 'RISK_MANAGE', scope);
  const { area, ...details } = input;
  const risk = await tx.riskItem.create({ data: { ...scope, title: area, ...details, createdBy: actorId } });
  await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'RISK_CREATED',
    payload: { riskId: risk.id, title: area, significanceDecision: details.significanceDecision } } });
  return { riskId: risk.id, ...input, assessmentId: null, likelihood: null, magnitude: null, fraud: false,
    criticalEstimate: false, band: null, assessmentRationale: null, assessedByUserId: null, clearanceId: null,
    clearedByUserId: null, clearanceNote: null, ownerAssignmentId: null, ownerUserId: null, ownerStaffingLevel: null };
}

export async function createRisk(actorId: string, engagementId: string, input: unknown, unitOfWork?: UnitOfWork) {
  const parsed = createRiskSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    await requireCapability(tx, actorId, 'RISK_MANAGE', firmScope(engagement));
    const risk = await tx.riskItem.create({ data: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId, title: parsed.data.title, description: parsed.data.description ?? null, createdBy: actorId } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'RISK_CREATED', payload: { riskId: risk.id, title: risk.title } } });
    return { riskId: risk.id, title: risk.title, currentBand: null, requiresPartnerClearance: false };
  });
}

export async function assessRiskBand(actorId: string, engagementId: string, riskId: string, input: unknown, unitOfWork?: UnitOfWork) {
  const parsed = assessRiskSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    await requireCapability(tx, actorId, 'RISK_MANAGE', firmScope(engagement));
    const risk = await tx.riskItem.findFirst({ where: { id: riskId, engagementId } });
    if (!risk) throw new NotFoundException('Risk not found');
    if (risk.significanceDecision === 'SIGNIFICANT' && !body.significant)
      throw new ConflictException('An identified significant risk cannot be downgraded');
    if (await tx.riskBandAssessment.findFirst({ where: { riskId, ruleVersion: reviewedRiskRuleVersion }, select: { id: true } }))
      throw new ConflictException('Reassess this risk through the reviewed audit plan');
    const proposal = await riskProposal(tx, await planningBasis(tx, engagementId), body.accountCode, body.significant, body.fraudRisk);
    return saveRiskBand(tx, engagementId, actorId, riskId, proposal);
  });
}

export const reviewedAssessment = z.strictObject({
  riskId: z.uuid(), accountCode: z.string().trim().min(1).max(120), likelihood: z.int().min(1).max(3),
  magnitude: z.int().min(1).max(3), fraud: z.boolean(), criticalEstimate: z.boolean(), rationale: narrative,
});

export async function riskProposal(tx: Tx, basis: Awaited<ReturnType<typeof planningBasis>>, accountCode: string,
  significant: boolean, fraudRisk: boolean, review?: z.infer<typeof reviewedAssessment>) {
  // The colour is taken from the approved materiality and the published balance it was calculated from. A stale or invalidated materiality is refused, never reused.
  const { assessment: materiality, publication: latestPublication, periodSource, ready } = basis;
  if (!materiality || materiality.status !== 'APPROVED') throw new ConflictException('Approve materiality before assessing risk colours');
  if (materiality.invalidation) throw new ConflictException('The approved materiality is invalidated; recalculate and approve it first');
  if (!ready) throw new ConflictException('The approved materiality is stale; recalculate and approve it against the current balances');
  let balance: Decimal6;
  if (periodSource) {
    // Sum every allocation, including the final residual, for this exact source account.
    const parts = periodSource.lines.filter(l => l.sourceAccountCode === accountCode);
    if (!parts.length) throw new NotFoundException('Account is not in the approved reporting context');
    balance = Decimal6.sum(parts.map(p => Decimal6.from(p.amount)));
  } else {
    if (!latestPublication) throw new ConflictException('The published balance is unavailable');
    const row = await tx.publishedBalanceRow.findUnique({ where: { publicationId_code: { publicationId: latestPublication.id, code: accountCode } } });
    if (!row) throw new NotFoundException('Account is not in the published trial balance');
    balance = Decimal6.from(row.current.toFixed(6));
  }
  const tolerableError = Decimal6.from(materiality.tolerableError.toFixed(6));
  const planningMateriality = Decimal6.from(materiality.planningMateriality.toFixed(6));
  const band = riskBand({ balance, tolerableError, planningMateriality }, significant, fraudRisk, review?.criticalEstimate);
  const figures = { absoluteBalance: balance.abs().toFixed(6), tolerableError: tolerableError.toFixed(6), planningMateriality: planningMateriality.toFixed(6) };
  return { accountCode, ...figures, materialityAssessmentId: materiality.id, significant, fraudRisk, band,
    ruleVersion: review ? reviewedRiskRuleVersion : riskBandRuleVersion,
    publicationId: materiality.publicationId, periodMappingId: materiality.periodMappingId,
    ...(review && { likelihood: review.likelihood, magnitude: review.magnitude,
      assessmentRationale: review.rationale, criticalEstimate: review.criticalEstimate }) };
}

export async function saveRiskBand(tx: Tx, engagementId: string, actorId: string, riskId: string,
  proposal: Awaited<ReturnType<typeof riskProposal>>) {
  const { publicationId, periodMappingId, ...data } = proposal;
  const { band, ruleVersion, accountCode, materialityAssessmentId, absoluteBalance, tolerableError, planningMateriality, significant, fraudRisk } = data;
  const assessment = await tx.riskBandAssessment.create({ data: { riskId, ...data, assessedBy: actorId } });
  await tx.auditEvent.create({ data: { engagementId, actorId, action: 'RISK_BAND_ASSESSED', payload: { riskId,
    assessmentId: assessment.id, band, ruleVersion, accountCode, materialityAssessmentId, publicationId, periodMappingId } } });
  return { assessmentId: assessment.id, riskId, band, accountCode, absoluteBalance, tolerableError, planningMateriality,
    significant, fraudRisk, requiresPartnerClearance: band === 'RED', cleared: false, ruleVersion };
}

export async function planningRisk(tx: Tx, scope: Scope, riskId: string, approvedId?: string) {
  const item = await tx.riskItem.findFirst({ where: { ...scope, id: riskId }, include: {
    assessments: { orderBy: currentOrder, take: 1, include: { clearances: true,
      assignments: { orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], take: 1 } } } } });
  if (!item?.significanceDecision || !item.assertion || !item.description || !item.drivers || !item.response) return null;
  const latest = item.assessments[0];
  const a = approvedId && latest?.materialityAssessmentId === approvedId ? latest : null;
  const owner = a?.assignments[0], clearance = a ? await validRiskClearance(tx, scope, a) : null;
  return { riskId, area: item.title, assertion: item.assertion, description: item.description, drivers: item.drivers,
    significanceDecision: item.significanceDecision, response: item.response, controlsConsidered: item.controlsConsidered,
    assessmentId: a?.id ?? null, assessedByUserId: a?.assessedBy ?? null, assessmentRationale: a?.assessmentRationale ?? null,
    likelihood: a?.likelihood ?? null, magnitude: a?.magnitude ?? null, fraud: a?.fraudRisk ?? false,
    criticalEstimate: a?.criticalEstimate ?? false, band: a?.band ?? null, accountCode: a?.accountCode ?? null,
    clearanceId: clearance?.id ?? null, clearedByUserId: clearance?.partnerId ?? null, clearanceNote: clearance?.note ?? null,
    ownerAssignmentId: owner?.id ?? null, ownerUserId: owner?.ownerUserId ?? null, ownerStaffingLevel: owner?.ownerStaffingLevel ?? null };
}

export async function clearRiskBand(actorId: string, engagementId: string, assessmentId: string, input: unknown, unitOfWork?: UnitOfWork,
  reviewedRiskId?: string) {
  const parsed = (reviewedRiskId ? z.strictObject({ note: narrative }) : clearRiskSchema).safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    await requireCapability(tx, actorId, 'RISK_PARTNER_CLEAR', firmScope(engagement));
    if (!await planningCapability(tx, actorId, 'RISK_PARTNER_CLEAR', firmScope(engagement)))
      throw new ForbiddenException('RISK_PARTNER_CLEAR is not granted for this engagement');
    const partner = await partnerAssignmentAt(tx, firmScope(engagement), actorId, new Date());
    const membership = await tx.membership.findFirst({ where: { ...firmScope(engagement), userId: actorId, role: 'APPROVER' }, select: { userId: true } });
    if (!partner || !membership)
      throw new ForbiddenException('An effective engagement Partner assignment is required for risk clearance');
    const assessment = await tx.riskBandAssessment.findUnique({ where: { id: assessmentId }, include: { risk: true } });
    if (!assessment || assessment.risk.engagementId !== engagementId) throw new NotFoundException('Risk band assessment not found');
    if (assessment.assessedBy === actorId) throw new ConflictException('The assessor cannot clear their own risk band');
    if (reviewedRiskId ? reviewedRiskId !== assessment.riskId : assessment.ruleVersion === reviewedRiskRuleVersion)
      throw new ConflictException('Review the current risk through the audit plan');
    if (assessment.band !== 'RED') throw new ConflictException('Partner clearance applies only to a red band assessment');
    const current = await tx.riskBandAssessment.findFirst({ where: { riskId: assessment.riskId }, orderBy: currentOrder });
    if (current?.id !== assessmentId) throw new ConflictException('A newer band assessment supersedes this one; clear the current assessment');
    const plan = await planningBasis(tx, engagementId);
    if (!plan.ready || plan.assessment?.id !== current.materialityAssessmentId)
      throw new ConflictException('Reassess the risk against the current approved materiality');
    const existing = await tx.riskPartnerClearance.findUnique({ where: { assessmentId } });
    if (existing) throw new ConflictException('This band assessment is already cleared');
    const clearance = await tx.riskPartnerClearance.create({ data: { assessmentId, partnerId: actorId, note: parsed.data.note } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'RISK_BAND_CLEARED', payload: { riskId: assessment.riskId, assessmentId, clearanceId: clearance.id } } });
    return { clearanceId: clearance.id, assessmentId, riskId: assessment.riskId, band: assessment.band };
  });
}

/**
 * Assigns the response owner, constrained by the assessed band and by clearance of a red band.
 * A user cannot assign a risk to themselves, and an assignment always binds the current assessment.
 */
export async function assignRiskOwner(actorId: string, engagementId: string, riskId: string, input: unknown, unitOfWork?: UnitOfWork,
  expectedAssessmentId?: string) {
  const parsed = assignRiskOwnerSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  return withUnitOfWork(unitOfWork, async ({ client: tx }) => {
    await lockForUpdate(tx, 'Engagement', engagementId);
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    await requireCapability(tx, actorId, 'RISK_MANAGE', firmScope(engagement));
    const risk = await tx.riskItem.findFirst({ where: { id: riskId, engagementId } });
    if (!risk) throw new NotFoundException('Risk not found');
    const current = await tx.riskBandAssessment.findFirst({ where: { riskId }, orderBy: currentOrder });
    if (!current) throw new ConflictException('Assess the risk band before assigning an owner');
    const plan = await planningBasis(tx, engagementId);
    if (!plan.ready || plan.assessment?.id !== current.materialityAssessmentId)
      throw new ConflictException('Reassess the risk against the current approved materiality');
    if (expectedAssessmentId && expectedAssessmentId !== current.id) throw new ConflictException('The risk assessment changed');
    if (!expectedAssessmentId && current.ruleVersion === reviewedRiskRuleVersion) throw new ConflictException('Assign the current risk through the audit plan');
    if (body.ownerUserId === actorId) throw new ConflictException('A user cannot assign a risk to themselves');
    const { team } = await planningTeam(tx, firmScope(engagement));
    const level = riskOwnerLevel(team.find(person => person.userId === body.ownerUserId)?.level);
    if (!level || level !== body.ownerStaffingLevel) throw new ConflictException('The current staffing level changed');
    const ownerRank = riskStaffingRanks[body.ownerStaffingLevel];
    const requiredRank = minimumRiskOwnerRank(current.band);
    if (ownerRank < requiredRank) throw new ConflictException(`A ${current.band} risk needs an owner at rank ${requiredRank} or above`);
    if (current.band === 'RED') {
      const clearances = await tx.riskPartnerClearance.findMany({ where: { assessmentId: current.id } });
      if (!await validRiskClearance(tx, firmScope(engagement), { assessedBy: current.assessedBy, clearances }))
        throw new ConflictException('A red band must be cleared by a Partner before it is assigned');
    }
    const assignment = await tx.riskOwnerAssignment.create({ data: { riskId, assessmentId: current.id, ownerUserId: body.ownerUserId, ownerStaffingLevel: body.ownerStaffingLevel, assignedBy: actorId } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'RISK_OWNER_ASSIGNED', payload: { riskId, assessmentId: current.id, band: current.band, ownerUserId: body.ownerUserId, ownerStaffingLevel: body.ownerStaffingLevel, assignmentId: assignment.id } } });
    return { assignmentId: assignment.id, riskId, assessmentId: current.id, band: current.band, ownerUserId: body.ownerUserId, ownerStaffingLevel: body.ownerStaffingLevel };
  });
}

export async function currentRisks(engagementId: string, page: PaginationQuery = { offset: 0, limit: 50 }) {
  const engagement = await loadEngagement(engagementId);
  const plan = await planningBasis(db, engagementId);
  const risks = await db.riskItem.findMany({ where: { engagementId }, orderBy: { createdAt: 'asc' }, skip: page.offset, take: page.limit, include: {
    assessments: { orderBy: currentOrder, include: { clearances: true } },
    assignments: { orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }] },
  } });
  const result = [];
  for (const risk of risks) {
    const latest = risk.assessments[0];
    const current = plan.ready && latest?.materialityAssessmentId === plan.assessment?.id ? latest : null;
    const owner = risk.assignments[0] ?? null;
    result.push({
      riskId: risk.id, title: risk.title, // The publication client accepts at most 2,000 characters. Never truncate a professional judgement.
      description: risk.description && risk.description.length > 2000 ? 'See the audit plan for the full risk description.' : risk.description, createdAt: risk.createdAt,
      currentBand: current?.band ?? null, currentAssessmentId: current?.id ?? null,
      requiresPartnerClearance: current?.band === 'RED', cleared: !!(current && await validRiskClearance(db, firmScope(engagement), current)),
      assessmentCount: risk.assessments.length,
      owner: owner && owner.assessmentId === current?.id ? { ownerUserId: owner.ownerUserId, ownerStaffingLevel: owner.ownerStaffingLevel, assignedAt: owner.assignedAt } : null,
    });
  }
  return result;
}
