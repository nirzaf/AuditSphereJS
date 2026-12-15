import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient as Tx } from '../../platform/unit-of-work.js';
import { planningPapers, planningSources } from '../fieldwork/public.js';
import { planningStaff } from '../practice/public.js';
import { deriveBenchmark, evaluatePracticalRounding, materialityBenchmarks, planningPolicy, riskBandRuleVersion, riskRoute } from './materiality.js';
import { planningBasis } from './planning-basis.js';
import { authorized, detail, lock } from './planning-commands.js';

const selection = z.strictObject({ mappingId: z.uuid().toLowerCase().optional() });
const labels = {
  REVENUE: 'Revenue (income section)',
  PROFIT_BEFORE_TAX: 'Profit before tax (mapped balances, excluding tax; no normalization applied)',
  TOTAL_ASSETS: 'Total assets', NET_ASSETS: 'Equity / net assets (assets less liabilities)',
};
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const overflow = () => new UiError(400, 'gate.blocked', 'The plan exceeds its review limit.');

function sourceView(selected: Awaited<ReturnType<typeof planningSources>>['selected']) {
  if (!selected) return null;
  const { mappingId, ...metadata } = selected.context;
  const lines = selected.lines.map(l => ({ ...l, amount: Decimal6.from(l.amount) }));
  const options = materialityBenchmarks.map(kind => {
    const derived = deriveBenchmark(kind, lines);
    return { kind, destinationCode: null, label: labels[kind], amount: derived?.amount.toFixed(6) ?? null, lineCount: derived?.lineCount ?? 0 };
  });
  return { ...metadata, mappingVersionId: mappingId, options };
}

async function peopleAndRisks(tx: Tx, scope: Scope, approvedId?: string) {
  const members = await tx.membership.findMany({ where: { ...scope, role: { not: 'BILLING' }, user: { active: true } },
    select: { role: true, userId: true, user: { select: { displayName: true } } }, orderBy: { userId: 'asc' }, take: 501 });
  if (members.length > 500) throw overflow();
  const names = new Map(members.map(m => [m.userId, m.user.displayName || m.userId]));
  const grades = await planningStaff(tx, scope.firmId, members.map(m => m.userId));
  const byUser = new Map(grades.map(g => [g.userId, g]));
  const team = members.flatMap(m => {
    const g = byUser.get(m.userId);
    return !g ? [] : [{ assignmentId: g.id, userId: m.userId, name: names.get(m.userId)!, level: g.grade,
      levelLabel: g.grade.replaceAll('_', ' '), authorizationRole: m.role, certified: g.certified }];
  });
  const items = await tx.riskItem.findMany({ where: scope, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 2001,
    include: { assessments: { orderBy: [{ assessedAt: 'desc' }, { id: 'desc' }], take: 1,
      include: { clearances: true, assignments: { orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], take: 1 } } } } });
  if (items.length > 2000) throw overflow();
  const routing = items.map(item => {
    const latest = item.assessments[0];
    const current = approvedId && latest?.materialityAssessmentId === approvedId ? latest : null;
    const owner = current?.assignments[0], clearance = current?.clearances[0];
    return { riskId: item.id, area: item.title, assertion: '', significanceDecision: current?.significant ? 'SIGNIFICANT' : 'NORMAL',
      assessmentId: current?.id ?? null, assessedByUserId: current?.assessedBy ?? null, band: current?.band ?? null,
      likelihood: current?.likelihood ?? null, magnitude: current?.magnitude ?? null, fraudRisk: current?.fraudRisk ?? false,
      route: current ? riskRoute(current.band) : 'Assessment required.', partnerReviewRequired: current?.band === 'RED',
      partnerCleared: !!clearance, partnerName: clearance ? names.get(clearance.partnerId) ?? null : null,
      ownerName: owner ? names.get(owner.ownerUserId) ?? null : null, ownerLevel: owner?.ownerStaffingLevel ?? null, criticalEstimate: false };
  });
  const risks = items.map((item, i) => ({ id: item.id, accountArea: item.title, description: item.description ?? '',
    assertion: routing[i]!.assertion, severity: routing[i]!.band ?? 'UNASSESSED', status: routing[i]!.partnerCleared ? 'CLEARED' : 'OPEN' }));
  return { team, risks, routing };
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
    // Native publications predate the reporting-period mapping catalogue. Never claim a matching period mapping.
    mappingVersionNumber: null, mappingVersionId: null, datasetId: m.datasetId, datasetDigest: m.datasetDigest,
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
    const register = await peopleAndRisks(tx, scope, basis.ready ? m?.assessmentId : undefined);
    const workpapers = await planningPapers(tx, actor, id);
    const professionalWorkBlocked = engagement.client.status === 'ARCHIVED' ||
      !['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION'].includes(engagement.state) ||
      !!await tx.engagementHold.count({ where: { ...scope, releasedAt: null } });
    const isPartner = await authorized(tx, actor, scope, 'APPROVE_MATERIALITY');
    const editable = !professionalWorkBlocked && m?.state === 'DRAFT' && !contexts.length;
    const canApproveMateriality = editable && isPartner && m.preparedByUserId !== actor.userId && m.roundedByUserId !== actor.userId;
    const canApplyPracticalRounding = editable && await authorized(tx, actor, scope, 'ROUND_MATERIALITY');
    const canAssignOwners = !professionalWorkBlocked && await planningCapability(tx, actor.userId, 'RISK_MANAGE', scope);
    await check();
    return { engagementId: id, limitedPlanning: true, professionalWorkBlocked, materiality, canApproveMateriality, canApplyPracticalRounding,
      ...register, workpapers, materialitySource, materialityContexts: contexts, latestCalculation,
      materialitySourceMessage: selected ? null : 'Select one approved mapping over a sealed balanced trial balance.',
      ...planningPolicy(), riskRuleVersion: riskBandRuleVersion, canAssignOwners, isPartner,
      // These source registers do not yet have target stores. Do not infer them from unrelated review notes or billing milestones.
      populations: [], findings: [], milestonePlan: null, fsliStratification: [] };
  });
}
