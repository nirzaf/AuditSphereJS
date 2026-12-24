import { partnerAssignmentAt } from './partner-authority.js';
import { canManageReportingProfile } from './audit-reporting-profile.js';
import { independentReviewer, reviewPartner } from './risk-reviewer.js';
import { fieldworkReview, planApproval, planRework } from './plan-approval.js';
import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient as Tx } from '../../platform/unit-of-work.js';
import { planningFindings, planningPapers, qualitativeRiskAvailable, planningInvestigations, planningPhysicalCustody, planningVariance, planningGoingConcern, planningManualResults, planningSupplementalProcedures, planningPopulations, planningSources } from '../fieldwork/public.js';
import { milestonesInScope, nativeSharedPbcHint } from '../practice/public.js';
import { planningTeam } from './planning-team.js';
import { evaluatePracticalRounding, planningPolicy, reviewedRiskRuleVersion, riskRoute } from './materiality.js';
import { sourceView } from './period-materiality.js';
import { planFsli } from './plan-fsli.js';
import { materialityRangesAt } from './audit-rules.js';
import { planningBasis } from './planning-basis.js';
import { validRiskClearance } from './risk-clearance-evidence.js';
import { currentRiskOwner } from './risk-owner-level.js';
import { authorized, detail, lock } from './planning-commands.js';

const selection = z.strictObject({ mappingId: z.uuid().toLowerCase().optional() });
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const overflow = () => new UiError(400, 'gate.blocked', 'The plan exceeds its review limit.');

async function peopleAndRisks(tx: Tx, scope: Scope, approvedId?: string) {
  const { team, names } = await planningTeam(tx, scope);
  const items = await tx.riskItem.findMany({ where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 2001,
    include: { assessments: { orderBy: [{ assessedAt: 'desc' }, { id: 'desc' }], take: 1,
      include: { clearances: true, assignments: { orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], take: 1 } } } } });
  if (items.length > 2000) throw overflow();
  const partner = items.some(r => r.significanceDecision === 'SIGNIFICANT' || r.assessments[0]?.significant)
    ? await reviewPartner(tx, scope, team) : null;
  const prior = partner ? await tx.engagementTransition.findFirst({
    where: { engagementId: scope.engagementId, command: { in: ['START_FIELDWORK', 'REAPPROVE_PLAN'] }, toState: 'FIELDWORK_EXECUTION' },
    orderBy: { version: 'desc' }, select: { evidence: true },
  }) : null;
  const pins = z.object({ planningApproval: z.object({ riskRouting: z.array(z.object({
    riskId: z.string(), assessmentId: z.string(), ownerAssignmentId: z.string().nullable(),
    reviewerUserId: z.string().optional(), reviewerAssignmentId: z.string().optional(),
  })) }) }).safeParse(prior?.evidence);
  const approved = new Map(pins.data?.planningApproval.riskRouting.map(row => [row.riskId, row]));
  const routeFor = async (item: (typeof items)[number]) => {
    const latest = item.assessments[0];
    const current = approvedId && latest?.materialityAssessmentId === approvedId ? latest : null;
    const owner = current ? currentRiskOwner(current.assignments[0], current, team) : null;
    const clearance = current ? await validRiskClearance(tx, scope, current) : null;
    const significant = item.significanceDecision === 'SIGNIFICANT' || current?.significant;
    const reviewer = significant && current ? independentReviewer(partner, current.assessedBy, owner?.assignment.ownerUserId) : null;
    const pin = approved.get(item.id);
    const responsibleReviewer = reviewer ? { name: reviewer.name, approved: !!pin && pin.assessmentId === current?.id &&
      pin.ownerAssignmentId === owner?.assignment.id && pin.reviewerUserId === reviewer.userId &&
      pin.reviewerAssignmentId === reviewer.assignmentId } : null;
    return { riskId: item.id, area: item.title, response: item.response, assertion: item.assertion ?? '',
      significanceDecision: significant ? 'SIGNIFICANT' : 'NORMAL', responsibleReviewer,
      assessmentId: current?.id ?? null, assessedByUserId: current?.assessedBy ?? null, band: current?.band ?? null,
      likelihood: current?.likelihood ?? null, magnitude: current?.magnitude ?? null, fraudRisk: current?.fraudRisk ?? false,
      route: current ? riskRoute(current.band) : 'Assessment required.', partnerReviewRequired: current?.band === 'RED',
      partnerCleared: !!clearance, partnerName: clearance ? names.get(clearance.partnerId) ?? null : null,
      ownerName: owner ? names.get(owner.assignment.ownerUserId) ?? null : null, ownerLevel: owner?.level ?? null, criticalEstimate: current?.criticalEstimate ?? false,
      accountCode: current?.accountCode ?? null, assessmentRationale: current?.assessmentRationale ?? null,
      identified: !!item.significanceDecision };
  };
  const routing: Awaited<ReturnType<typeof routeFor>>[] = [];
  for (const item of items) routing.push(await routeFor(item));
  const risks = items.map((item, i) => ({ id: item.id, accountArea: item.title, description: item.description ?? '',
    assertion: routing[i]!.assertion, severity: item.significanceDecision ? (item.significanceDecision === 'SIGNIFICANT' ? 'Significant' : 'Normal') : routing[i]!.band ?? 'UNASSESSED',
    status: routing[i]!.partnerCleared ? 'CLEARED' : item.significanceDecision ? 'IDENTIFIED' : 'OPEN' }));
  const indicators = routing.map((row, i) => ({
    area: row.area, accountCode: row.accountCode, significantRisk: row.significanceDecision === 'SIGNIFICANT',
    criticalEstimate: row.criticalEstimate || [items[i]!.description, items[i]!.drivers].some(value =>
      value && /\b(?:critical|key)\s+(?:accounting\s+)?estimates?\b/i.test(value)),
    fraudRisk: row.fraudRisk, highInherentRisk: row.likelihood === 3 && (row.magnitude ?? 0) >= 2,
  }));
  return { team, risks, routing, indicators };
}

function calculation(m: NonNullable<Awaited<ReturnType<typeof detail>>>, row: NonNullable<Awaited<ReturnType<typeof planningBasis>>['assessment']>) {
  const adjustment = m.roundingDecisionId ? evaluatePracticalRounding({
    planningMateriality: Decimal6.from(m.computedPlanningMateriality), tolerableError: Decimal6.from(m.computedTolerableError),
    sadThreshold: Decimal6.from(m.computedSadThreshold) }, { planningMateriality: Decimal6.from(m.planningMateriality),
    tolerableError: Decimal6.from(m.tolerableError), sadThreshold: Decimal6.from(m.sadThreshold) }).adjustment : null;
  const route = m.state === 'STALE' ? 'The approved mapping or trial balance changed. Recalculate before approval.'
    : m.state === 'APPROVED' ? 'Approved and bound to the current mapping and trial balance.' : 'Awaiting independent Engagement Partner materiality approval.';
  return { assessmentId: m.assessmentId, state: m.state, route, benchmarkKind: m.benchmarkKind, destinationCode: m.destinationCode,
    benchmarkAmount: m.benchmarkAmount, currency: m.currency, sourceLineCount: row.sourceLineCount,
    mappingVersionNumber: row.mappingVersion, mappingVersionId: row.periodMappingId, datasetId: m.datasetId, datasetDigest: m.datasetDigest,
    ratePercent: m.ratePercent, performancePercent: m.performancePercent, trivialPercent: m.trivialPercent,
    planningMateriality: m.planningMateriality, tolerableError: m.tolerableError, sadThreshold: m.sadThreshold, policyVersion: m.policyVersion,
    rounding: !adjustment ? null : { decidedAt: row.calculatedAt.toISOString(), decidedByUserId: m.roundedByUserId,
      rationale: m.roundingRationale, adjustedPlanningMateriality: m.planningMateriality, adjustedTolerableError: m.tolerableError,
      adjustedSadThreshold: m.sadThreshold, planningDeltaPercent: adjustment.planningDeltaPercent,
      tolerableDeltaPercent: adjustment.tolerableDeltaPercent, sadDeltaPercent: adjustment.sadDeltaPercent } };
}

export function auditPlan(actor: StaffSessionActor, id: string, raw: unknown) {
  const parsed = selection.safeParse(raw);
  if (!parsed.success) throw new UiError(400, 'audit-planning.invalid');
  return runUnitOfWork(async ({ client: tx }) => {
    const { scope, engagement } = await lock(tx, actor, id);
    const check = async () => {
      await requireStaffSession(tx, actor);
      if (!await tx.membership.findFirst({ where: { ...scope, userId: actor.userId, role: { in: ['PREPARER','REVIEWER','APPROVER','ADMIN'] } } }) ||
          !await planningCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw denied();
    };
    await check();
    // Named non-audit routes can have commercial terms without an approved professional planning profile.
    // A null legacy route retains the existing planning read; it does not authorize audit lifecycle exits.
    const { serviceRoute } = await tx.engagement.findFirstOrThrow({ where: { id, firmId: scope.firmId, clientId: scope.clientId },
      select: { serviceRoute: true } });
    if (serviceRoute !== null && serviceRoute !== 'FinancialStatementAudit') {
      await check();
      return { engagementId: id, auditPlanningAvailability: 'UNAVAILABLE_FOR_SERVICE' as const, serviceRoute };
    }
    const { contexts, selected } = await planningSources(tx, scope, actor.userId, parsed.data.mappingId);
    const materialitySource = sourceView(selected);
    const basis = await planningBasis(tx, id);
    const m = await detail(tx, scope, undefined, basis);
    const latestCalculation = m && basis.assessment ? calculation(m, basis.assessment) : null;
    const materiality = m ? { id: m.assessmentId, preparedByUserId: m.preparedByUserId, benchmarkSource: m.benchmarkKind,
      benchmarkVersion: m.policyVersion, rationale: m.rationale, benchmarkAmount: m.benchmarkAmount, rateApplied: m.ratePercent,
      overallMateriality: m.planningMateriality, performanceMateriality: m.tolerableError, clearlyTrivialThreshold: m.sadThreshold,
      qualitativeConsiderations: m.qualitativeConsiderations, status: m.state === 'STALE' ? 'RECALCULATION_REQUIRED' : m.state,
      approvedByUserId: basis.ready ? m.approvedByUserId : null, approvedAt: basis.ready ? m.approvedAt : null } : null;
    const { indicators, ...register } = await peopleAndRisks(tx, scope, basis.ready ? m?.assessmentId : undefined);
    const milestonePlan = await milestonesInScope(tx, actor, { clientId: scope.clientId, engagementId: id }) ?? null;
    const workpapers = await planningPapers(tx, actor, id);
    const findings = await planningFindings(tx, actor, scope);
    const populations = await planningPopulations(tx, actor, scope);
    const nativeSupplementalProcedures = await planningSupplementalProcedures(tx, actor, scope);
    const nativeManualResults = await planningManualResults(tx, actor, scope);
    const nativeGoingConcern = await planningGoingConcern(tx, actor, scope);
    const nativeVarianceInvestigations = await planningVariance(tx, actor, scope);
    const nativeQualitativeRisk = await qualitativeRiskAvailable(tx,actor,scope);
    const nativeInvestigations = await planningInvestigations(tx,actor,scope);
    const nativeSharedPbcAvailable = await nativeSharedPbcHint(tx, actor, scope);
    const nativePhysicalCustody = await planningPhysicalCustody(tx, actor, scope);
    const professionalWorkBlocked = engagement.client.status === 'ARCHIVED' ||
      !['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION'].includes(engagement.state) ||
      !!await tx.engagementHold.count({ where: { ...scope, releasedAt: null } });
    const isPartner = await authorized(tx, actor, scope, 'CLEAR_RISK');
    const materialityApprover = await authorized(tx, actor, scope, 'APPROVE_MATERIALITY');
    const matching = basis.assessment?.periodMappingId ? selected?.context.mappingId === basis.assessment.periodMappingId : !contexts.length;
    const fsliStratification = matching && basis.current && basis.periodSource && m && (m.state === 'DRAFT' || m.state === 'APPROVED')
      ? planFsli(basis.periodSource.lines, m, indicators) : [];
    const editable = !professionalWorkBlocked && m?.state === 'DRAFT' && matching;
    const manageRisks = !professionalWorkBlocked && await authorized(tx, actor, scope, 'CREATE_RISK');
    const canCreateRisk = manageRisks && register.risks.length < 2000;
    const canAssessRisk = manageRisks && basis.ready && matching;
    const canCalculateMateriality = !!selected && !professionalWorkBlocked && await authorized(tx, actor, scope, 'CALCULATE_MATERIALITY');
    const adjustments = basis.assessment?.periodAdjustments ?? basis.assessment?.normalizationAdjustments;
    const canApproveMateriality = editable && materialityApprover && m.preparedByUserId !== actor.userId && m.roundedByUserId !== actor.userId &&
      (!Array.isArray(adjustments) || !adjustments.length || !!await partnerAssignmentAt(tx, scope, actor.userId, new Date()));
    const canApplyPracticalRounding = editable && await authorized(tx, actor, scope, 'ROUND_MATERIALITY');
    const canAssignOwners = !professionalWorkBlocked && basis.ready && matching && await authorized(tx, actor, scope, 'ASSIGN_RISK_OWNER');
    const canClearRisk = !professionalWorkBlocked && basis.ready && matching && isPartner;
    const reportingProfileAvailable = !professionalWorkBlocked && serviceRoute === 'FinancialStatementAudit' &&
      await canManageReportingProfile(tx, scope, actor.userId);
    const rework = ['MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'].includes(engagement.state) && engagement.client.status !== 'ARCHIVED' &&
      serviceRoute === 'FinancialStatementAudit' ? await planRework(tx, actor, scope) : null;
    const fieldwork = !professionalWorkBlocked && matching && serviceRoute === 'FinancialStatementAudit' &&
      engagement.state === 'FIELDWORK_EXECUTION' ? await fieldworkReview(tx, actor, scope, register.team) : null;
    const approval = !professionalWorkBlocked && matching && serviceRoute === 'FinancialStatementAudit' &&
      ['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state) ? await planApproval(tx, actor, scope) : null;
    await check();
    return { engagementId: id, reportingProfileAvailable, rework, fieldwork, ...approval, limitedPlanning: true, canClearRisk, canAssessRisk, canCreateRisk, canCalculateMateriality, professionalWorkBlocked, materiality, canApproveMateriality, canApplyPracticalRounding,
      ...register, workpapers, materialitySource, materialityContexts: contexts, latestCalculation,
      materialitySourceMessage: selected ? null : 'Select one approved mapping over a sealed balanced trial balance.',
      ...planningPolicy(await materialityRangesAt(tx, actor.firmId, id, new Date())), riskRuleVersion: reviewedRiskRuleVersion, canAssignOwners, isPartner,
      ...findings, ...populations, nativeQualitativeRisk, nativeInvestigations, nativeSharedPbcAvailable, nativePhysicalCustody, nativeSupplementalProcedures, nativeVarianceInvestigations, nativeGoingConcern, nativeManualResults, milestonePlan, fsliStratification };
  });
}
