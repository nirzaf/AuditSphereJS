import { periodAdjustmentsSchema } from './period-adjustments.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { moneySchema, normalizationAdjustmentSchema } from '@auditsphere/contracts';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { runUnitOfWork, type TransactionClient as Tx } from '../../platform/unit-of-work.js';
import { planningTeam } from './planning-team.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { appendProcedureRisk, procedureRiskState, accountingGeneration, planningSources } from '../fieldwork/public.js';
import { periodProposal, savePeriodAssessment, sourceView } from './period-materiality.js';
import { isAuditManagerAt } from '../practice/public.js';
import { evaluatePracticalRounding, materialityBenchmarks, minimumRiskOwnerRank, reviewedRiskRuleVersion } from './materiality.js';
import { approveMaterialityAssessment, roundMaterialityAssessment } from './materiality-service.js';
import { assignRiskOwner, clearRiskBand, riskOwnerLevel, riskStaffingRanks, identifiedRisk, identifyRisk, planningRisk, reviewedAssessment, riskProposal, saveRiskBand } from './risk-service.js';
import { legacyMaterialityApprovalJson } from './materiality-legacy-approval.js';
import { materialityRangesAt } from './audit-rules.js';
import { planningBasis } from './planning-basis.js';

const guid = z.uuid().toLowerCase().refine(id => id !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const action = z.enum(['CALCULATE_MATERIALITY', 'ROUND_MATERIALITY', 'APPROVE_MATERIALITY', 'CREATE_RISK', 'ASSESS_RISK', 'ASSIGN_RISK_OWNER', 'CLEAR_RISK','LINK_PROCEDURE_RISK']);
type Action = z.infer<typeof action>;
const pins = { mappingId: guid, expectedDatasetId: guid, expectedMappingVersion: z.string().regex(/^[1-9]\d{0,18}$/), expectedDatasetDigest: sha };
const stateInput = z.union([
  z.strictObject({ action: z.literal('LINK_PROCEDURE_RISK'), procedureId: guid, riskId: guid.optional() }),
  z.strictObject({ action: z.literal('CALCULATE_MATERIALITY'), ...pins }),
  z.strictObject({ action: z.literal('CALCULATE_MATERIALITY') }),
  z.strictObject({ action: z.literal('CREATE_RISK') }),
  z.strictObject({ action: z.enum(['ASSESS_RISK','ASSIGN_RISK_OWNER','CLEAR_RISK']), riskId: guid }),
  z.strictObject({ action: z.enum(['ROUND_MATERIALITY','APPROVE_MATERIALITY']), assessmentId: guid.optional() }),
]);
const exact = moneySchema.transform(value => Decimal6.from(value).toFixed(6));
const percent = exact.refine(value => value.endsWith('00'));
const calculation = z.strictObject({ periodAdjustments: periodAdjustmentsSchema.optional(), benchmarkKind: z.enum(materialityBenchmarks), destinationCode: z.null(),
  ratePercent: percent, performancePercent: percent, trivialPercent: percent, rationale: z.string().trim().min(1).max(4000),
  qualitativeConsiderations: z.string().trim().max(4000).nullable().transform(value => value || null),
  mappingId: pins.mappingId.nullable(), expectedDatasetId: pins.expectedDatasetId.nullable(),
  expectedMappingVersion: pins.expectedMappingVersion.nullable(), expectedDatasetDigest: pins.expectedDatasetDigest.nullable(),
}).refine(c => !c.periodAdjustments || c.benchmarkKind === 'PROFIT_BEFORE_TAX').refine(c => [c.expectedDatasetId, c.expectedMappingVersion, c.expectedDatasetDigest].every(v => !!v === !!c.mappingId));
const unused = { createRisk: z.null(), assessRisk: z.null(), assignRiskOwner: z.null(), clearRisk: z.null(), linkProcedureRisk: z.null() };
const fields = z.discriminatedUnion('action', [
  z.strictObject({ ...unused, calculate: z.null(), round: z.null(), approve: z.null(), action: z.literal('LINK_PROCEDURE_RISK'),
    linkProcedureRisk: z.strictObject({ procedureId: guid, riskId: guid.nullable(), expectedRiskId: guid.nullable() }) }),
  z.strictObject({ ...unused, calculate: z.null(), round: z.null(), approve: z.null(), action: z.literal('ASSIGN_RISK_OWNER'),
    assignRiskOwner: z.strictObject({ riskId: guid, expectedAssessmentId: guid, ownerUserId: guid }) }),
  z.strictObject({ ...unused, calculate: z.null(), round: z.null(), approve: z.null(), action: z.literal('CLEAR_RISK'),
    clearRisk: z.strictObject({ riskId: guid, expectedAssessmentId: guid, note: z.string().trim().min(1).max(4000) }) }),
  z.strictObject({ ...unused, action: z.literal('ASSESS_RISK'), assessRisk: reviewedAssessment, calculate: z.null(), round: z.null(), approve: z.null() }),
  z.strictObject({ ...unused, action: z.literal('CREATE_RISK'), createRisk: identifiedRisk, calculate: z.null(), round: z.null(), approve: z.null() }),
  z.strictObject({ ...unused, action: z.literal('CALCULATE_MATERIALITY'), calculate: calculation, round: z.null(), approve: z.null() }),
  z.strictObject({ ...unused, calculate: z.null(), action: z.literal('ROUND_MATERIALITY'), approve: z.null(),
    round: z.strictObject({ assessmentId: guid, planningMateriality: exact, tolerableError: exact, sadThreshold: exact, rationale: z.string().trim().min(1).max(4000) }) }),
  z.strictObject({ ...unused, calculate: z.null(), action: z.literal('APPROVE_MATERIALITY'), round: z.null(), approve: z.strictObject({ assessmentId: guid }) }),
]);
const command = z.strictObject({ fields, requestId: guid, reviewBasis: sha, reviewed: z.boolean(), expectedRequestHash: sha.nullable() });
const invalid = () => new UiError(400, 'audit-planning.invalid', 'Review the exact planning decision.');
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');
const stale = () => new UiError(409, 'revision.stale', 'The planning basis changed. Review the current assessment.');
const conflict = () => new UiError(409, 'idempotency.conflict', 'This request belongs to a different planning decision.');

export async function lock(tx: Tx, actor: Actor, engagementId: string) {
  if (!actor.staff || !guid.safeParse(engagementId).success) throw denied();
  await lockStaffSession(tx, actor);
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  const engagement = await tx.engagement.findFirst({ where: { id: engagementId, firmId: actor.firmId },
    select: { clientId: true, version: true, state: true, client: { select: { status: true } } } });
  if (!engagement) throw denied();
  const scope = { firmId: actor.firmId, clientId: engagement.clientId, engagementId };
  if (!await planningCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw denied();
  return { engagement, scope };
}

export async function authorized(tx: Tx, actor: Actor, scope: Scope, intent: string) {
  if (!action.safeParse(intent).success) return false;
  if (intent === 'LINK_PROCEDURE_RISK') return planningCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope);
  if (intent === 'CLEAR_RISK') {
    const at = new Date();
    return await planningCapability(tx, actor.userId, 'RISK_PARTNER_CLEAR', scope, at) &&
      !!await tx.membership.findFirst({ where: { ...scope, userId: actor.userId, role: 'APPROVER' }, select: { userId: true } }) &&
      !!await partnerAssignmentAt(tx, scope, actor.userId, at);
  }
  if (intent === 'ASSIGN_RISK_OWNER') {
    const at = new Date();
    return await planningCapability(tx, actor.userId, 'RISK_MANAGE', scope, at) &&
      (await isAuditManagerAt(tx, actor.firmId, actor.userId, at) || await planningCapability(tx, actor.userId, 'RISK_PARTNER_CLEAR', scope, at));
  }
  const capability = intent === 'CREATE_RISK' || intent === 'ASSESS_RISK' ? 'RISK_MANAGE' : intent === 'APPROVE_MATERIALITY' ? 'MATERIALITY_APPROVE' : 'MATERIALITY_MANAGE';
  const at = new Date();
  return await planningCapability(tx, actor.userId, capability, scope, at) &&
    (intent !== 'ROUND_MATERIALITY' || await isAuditManagerAt(tx, actor.firmId, actor.userId, at));
}

export async function detail(tx: Tx, scope: Scope, assessmentId?: string, existing?: Awaited<ReturnType<typeof planningBasis>>) {
  const basis = existing ?? await planningBasis(tx, scope.engagementId);
  const m = basis.assessment;
  if (assessmentId && m?.id !== assessmentId) {
    if (!await tx.materialityAssessment.findFirst({ where: { ...scope, id: assessmentId }, select: { id: true } })) throw denied();
    throw stale();
  }
  if (!m) return null;
  const publication = m.publicationId ? await tx.balancePublication.findFirstOrThrow({ where: { ...scope, id: m.publicationId },
    select: { mappingApprovalId: true, importId: true, sourceImport: { select: { sha256: true } } } }) : null;
  const [root] = await tx.$queryRaw<{ id: string }[]>`
    WITH RECURSIVE chain AS (
      SELECT id, "roundedFromId" FROM "MaterialityAssessment" WHERE id = ${m.id}::uuid
      UNION ALL SELECT a.id, a."roundedFromId" FROM "MaterialityAssessment" a
        JOIN chain c ON a.id = c."roundedFromId" WHERE a."engagementId" = ${scope.engagementId}::uuid
    ) SELECT id FROM chain WHERE "roundedFromId" IS NULL`;
  if (!root) throw stale();
  const raw = Decimal6.from((m.rawPlanningMateriality ?? m.planningMateriality).toFixed(6));
  const performancePercent = m.performancePercent.toFixed(6);
  const trivialPercent = m.trivialPercent.toFixed(6);
  return { assessmentId: m.id, calculationId: root.id, roundingDecisionId: m.roundedFromId ? m.id : null,
    preparedByUserId: m.calculatedBy, state: !basis.current || m.invalidation || (m.status === 'APPROVED' && !basis.independent) ? 'STALE' : m.status,
    benchmarkKind: m.benchmarkKind, destinationCode: m.destinationCode, currency: m.currency, benchmarkAmount: m.benchmarkAmount.toFixed(6),
    ratePercent: m.ratePercent.toFixed(6), performancePercent, trivialPercent, computedPlanningMateriality: raw.toFixed(6),
    computedTolerableError: Decimal6.percentOf(raw, Decimal6.from(performancePercent)).toFixed(6),
    computedSadThreshold: Decimal6.percentOf(raw, Decimal6.from(trivialPercent)).toFixed(6),
    planningMateriality: m.planningMateriality.toFixed(6), tolerableError: m.tolerableError.toFixed(6), sadThreshold: m.sadThreshold.toFixed(6),
    rationale: m.benchmarkRationale ?? '', qualitativeConsiderations: m.qualitativeConsiderations, roundingRationale: m.roundingRationale, roundedByUserId: m.roundedBy,
    mappingId: publication ? publication.mappingApprovalId : m.periodMappingId, mappingVersion: m.mappingVersion ? String(m.mappingVersion) : null,
    datasetId: publication ? publication.importId : m.datasetId,
    datasetDigest: publication ? publication.sourceImport.sha256 : m.datasetDigest, policyVersion: m.policyVersion, approvedByUserId: m.approvedBy, approvedAt: m.approvedAt?.toISOString() ?? null };
}

type Context = Awaited<ReturnType<typeof lock>>;
async function state(tx: Tx, actor: Actor, { scope, engagement }: Context, intent: Action, assessmentId?: string,
  expected?: Partial<Pick<z.infer<typeof calculation>, keyof typeof pins>>, riskId?: string, procedureId?: string) {
  if (!await authorized(tx, actor, scope, intent)) throw denied();
  const basis = await planningBasis(tx, scope.engagementId);
  const materiality = await detail(tx, scope, assessmentId, basis);
  const risk = riskId ? await planningRisk(tx, scope, riskId, basis.ready ? basis.assessment?.id : undefined) : null;
  if (riskId && !risk) throw denied();
  const linkState = procedureId ? await procedureRiskState(tx, scope, procedureId) : null;
  const blockers: string[] = [];
  if (engagement.client.status === 'ARCHIVED' || !['PORTAL_ACTIVE_PLANNING','FIELDWORK_EXECUTION'].includes(engagement.state) ||
    await tx.engagementHold.count({ where: { ...scope, releasedAt: null } })) blockers.push('Professional work is blocked.');
  // All reviewed actions show the available source. Only calculation accepts an explicit selection.
  const { selected } = await planningSources(tx, scope, actor.userId, expected?.mappingId ?? undefined);
  const { team } = await planningTeam(tx, scope);
  const owners = team.map(({ userId, name, level }) => ({ userId, name, staffingLevel: level }));
  const { inputGeneration } = await accountingGeneration(tx, scope);
  const view = sourceView(selected);
  if (expected?.mappingId && (!view || view.datasetId !== expected.expectedDatasetId ||
      String(view.mappingVersion) !== expected.expectedMappingVersion || view.datasetDigest !== expected.expectedDatasetDigest)) throw stale();
  const source = view && selected ? { ...selected.context, mappingVersion: String(view.mappingVersion), benchmarks: view.options } : null;
  if (intent === 'CALCULATE_MATERIALITY') {
    if (!view) blockers.push('Select an approved mapping over a sealed balanced trial balance.');
  } else if (intent === 'CREATE_RISK') {
    if (await tx.riskItem.count({ where: scope }) >= 2000) blockers.push('The interactive risk register is full.');
  } else if (intent === 'ASSESS_RISK') {
    if (!basis.ready) blockers.push('Approve current materiality before assessing risk.');
  } else if (intent === 'CLEAR_RISK' || intent === 'ASSIGN_RISK_OWNER') {
    if (!risk?.assessmentId) blockers.push('Assess the risk against current approved materiality first.');
    else if (intent === 'CLEAR_RISK') {
      if (risk.band !== 'RED' || risk.clearanceId || risk.assessedByUserId === actor.userId)
        blockers.push('An uncleared red assessment and an independent Partner are required.');
    } else if (risk.band === 'RED' && !risk.clearanceId) blockers.push('Partner clearance is required before assigning a red risk.');
  } else if (intent !== 'LINK_PROCEDURE_RISK' && materiality?.state !== 'DRAFT') blockers.push('The current source-bound draft is required.');
  if (linkState?.adoptionId && riskId && linkState.applicability !== 'APPLICABLE')
    blockers.push('Select an applicable workprogram procedure.');
  if (intent === 'APPROVE_MATERIALITY' && (materiality?.preparedByUserId === actor.userId || materiality?.roundedByUserId === actor.userId))
    blockers.push('Independent Partner approval is required.');
  const adjustments = basis.assessment?.periodAdjustments ?? basis.assessment?.normalizationAdjustments;
  const normalized = intent === 'APPROVE_MATERIALITY' && Array.isArray(adjustments) && adjustments.length > 0;
  const assignment = normalized ? await partnerAssignmentAt(tx, scope, actor.userId, new Date()) : null;
  if (normalized && !assignment) blockers.push('Normalised profit requires an active Engagement Partner assignment.');
  const normalization = basis.assessment?.periodAdjustments != null
    ? (assignment || intent === 'ROUND_MATERIALITY') && basis.policyCurrent
      ? { periodAdjustments: periodAdjustmentsSchema.parse(adjustments) } : {}
    : assignment && Array.isArray(adjustments) && basis.policyCurrent
    ? { normalizationAdjustments: adjustments.map(item => normalizationAdjustmentSchema.parse(item)) } : {};
  const reviewBasis = dotnetJsonHash({ scope, engagement, actor: actor.userId, epoch: actor.generation, intent, materiality, ...normalization, ...(assignment && { partnerAssignmentId: assignment.id }), blockers, inputGeneration, owners, risk, ...(linkState && { linkState }), riskRule: reviewedRiskRuleVersion, ...(source && { source, explicit: !!expected?.mappingId }) });
  return { selected, view, basis, linkState, current: { engagementId: scope.engagementId, clientId: scope.clientId, action: intent, reviewBasis, canProceed: !blockers.length,
    blockers, materiality, ...normalization, source, owners, risk, procedure: linkState?.procedure ?? null } };
}

/** Source-compatible path-only approval for an already calculated period assessment.
 * Never substitute the newest assessment or approve the legacy publication model.
 * The explicit review/receipt contract used by the Angular planner is unchanged.
 */
export function approvePeriodMateriality(actor: Actor, id: string, body: unknown) {
  const parsed = guid.safeParse(id);
  if (!actor.staff || !parsed.success) throw denied();
  if (body !== undefined && !z.strictObject({}).safeParse(body).success) throw invalid();
  const assessmentId = parsed.data;
  return runUnitOfWork(async unit => {
    const tx = unit.client;
    const row = await tx.materialityAssessment.findFirst({ where: { firmId: actor.firmId, id: assessmentId },
      select: { clientId: true, engagementId: true, calculatedBy: true, roundedBy: true, periodMappingId: true } });
    if (!row) throw denied();
    const context = await lock(tx, actor, row.engagementId);
    const { scope } = context;
    const intent = 'APPROVE_MATERIALITY';
    if (scope.clientId !== row.clientId || !await authorized(tx, actor, scope, intent) ||
        row.calculatedBy === actor.userId || row.roundedBy === actor.userId) throw denied();
    const { basis, current } = await state(tx, actor, context, intent);
    if (basis.assessment?.id !== assessmentId)
      throw new UiError(400, 'protected-state.denied', 'Approve the current assessment, not a superseded version.');
    if (basis.assessment.periodAdjustments != null) throw new UiError(400, 'gate.blocked', 'Review the profit adjustments in the planning preview before approval.');
    if (!row.periodMappingId || !basis.policyCurrent)
      throw new UiError(400, 'gate.blocked', 'Recalculate materiality from an approved period mapping and current policy.');
    if (!basis.current || basis.assessment.invalidation) throw new UiError(409, 'generation.stale');
    if (basis.assessment.status !== 'DRAFT' || basis.assessment.approvedAt || basis.assessment.approvedBy)
      throw new UiError(400, 'protected-state.denied', 'Only a draft assessment can be approved.');
    if (!current.canProceed) throw new UiError(400, 'gate.blocked', current.blockers.join(' '));
    await approveMaterialityAssessment(actor.userId, scope.engagementId, assessmentId,
      { idempotencyKey: randomUUID() }, unit, 'planning');
    const saved = await detail(tx, scope, assessmentId);
    const json = saved && legacyMaterialityApprovalJson(assessmentId, actor.userId, saved);
    if (!json) throw stale();
    await requireStaffSession(tx, actor);
    if (!await authorized(tx, actor, scope, intent) ||
        !await planningCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw denied();
    return json;
  });
}

export function planningState(actor: Actor, id: string, query: unknown) {
  const parsed = stateInput.safeParse(query);
  if (!parsed.success) throw invalid();
  const input = parsed.data;
  return runUnitOfWork(async ({ client: tx }) => (await state(tx, actor, await lock(tx, actor, id), input.action,
    'assessmentId' in input ? input.assessmentId : undefined, 'mappingId' in input ? input : undefined, 'riskId' in input ? input.riskId : undefined,
    'procedureId' in input ? input.procedureId : undefined)).current);
}

async function lookup(tx: Tx, actor: Actor, scope: Scope, requestId: string, requestHash: string) {
  const row = await tx.planningReceipt.findUnique({ where: { firmId_actorId_requestId: { firmId: actor.firmId, actorId: actor.userId, requestId } } });
  if (!row) return null;
  if (row.actorEpoch !== actor.generation) throw new UiError(409, 'generation.stale');
  if (row.engagementId !== scope.engagementId || row.clientId !== scope.clientId || row.requestHash !== requestHash) throw conflict();
  if (!await authorized(tx, actor, scope, row.action)) throw denied();
  return row.receipt;
}

export function planningLookup(actor: Actor, id: string, requestId: string, hash: unknown) {
  if (!guid.safeParse(requestId).success || !sha.safeParse(hash).success) throw invalid();
  return runUnitOfWork(async ({ client: tx }) => {
    const { scope } = await lock(tx, actor, id);
    const receipt = await lookup(tx, actor, scope, requestId, String(hash));
    return { found: !!receipt, receipt };
  });
}

export function planningCommand(actor: Actor, id: string, body: unknown, execute: boolean) {
  const parsed = command.safeParse(body);
  if (!parsed.success || parsed.data.reviewed !== execute || !!parsed.data.expectedRequestHash !== execute) throw invalid();
  const { requestId, reviewBasis, fields: canonicalInput, expectedRequestHash } = parsed.data;
  const { action: intent, calculate, round, approve, createRisk, assessRisk, assignRiskOwner: assign, clearRisk: clear, linkProcedureRisk: link } = canonicalInput;
  const target = assign ?? clear;
  const assessmentId = round?.assessmentId ?? approve?.assessmentId;
  const requestHash = dotnetJsonHash({ firmId: actor.firmId, actorId: actor.userId, actorEpoch: actor.generation, id, requestId, reviewBasis, canonicalInput });
  if (execute && requestHash !== expectedRequestHash) throw conflict();
  return runUnitOfWork(async unit => {
    const tx = unit.client;
    if (execute) await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${actor.userId}::uuid FOR UPDATE`;
    const context = await lock(tx, actor, id);
    const { scope } = context;
    if (execute) {
      const prior = await lookup(tx, actor, scope, requestId, requestHash);
      if (prior) return { value: prior };
    }
    const { current, selected, view, basis, linkState } = await state(tx, actor, context, intent, assessmentId, calculate ?? undefined, assessRisk?.riskId ?? target?.riskId ?? link?.riskId ?? undefined, link?.procedureId);
    const m = current.materiality;
    if (current.reviewBasis !== reviewBasis) throw stale();
    if (target && current.risk?.assessmentId !== target.expectedAssessmentId) throw stale();
    if (link && current.procedure?.riskId !== link.expectedRiskId) throw stale();
    const owner = assign && current.owners.find(o => o.userId === assign.ownerUserId);
    const level = riskOwnerLevel(owner?.staffingLevel);
    if (assign) {
      if (!level || !current.risk?.band) current.blockers.push('Select a current staffed owner.');
      else if (assign.ownerUserId === actor.userId) current.blockers.push('You cannot assign this risk to yourself.');
      else if (riskStaffingRanks[level]! < minimumRiskOwnerRank(current.risk.band)) current.blockers.push('The owner does not meet the minimum staffing level.');
    }
    const proposal = calculate && view ? periodProposal(view, calculate, await materialityRangesAt(tx, actor.firmId, id, new Date())) : null;
    if (proposal?.error) current.blockers.push(proposal.error);
    const figures = proposal?.figures;
    let outcome = calculate ? figures && view ? { benchmarkAmount: figures.benchmarkAmount.toFixed(6), currency: view.currency,
      planningMateriality: figures.planningMateriality.toFixed(6), tolerableError: figures.tolerableError.toFixed(6),
      sadThreshold: figures.sadThreshold.toFixed(6) } : null : m && { benchmarkAmount: m.benchmarkAmount, currency: m.currency,
      planningMateriality: m.planningMateriality, tolerableError: m.tolerableError, sadThreshold: m.sadThreshold };
    if (round && m && outcome) {
      const { adjustment, error } = evaluatePracticalRounding({
        planningMateriality: Decimal6.from(m.computedPlanningMateriality), tolerableError: Decimal6.from(m.computedTolerableError),
        sadThreshold: Decimal6.from(m.computedSadThreshold),
      }, { planningMateriality: Decimal6.from(round.planningMateriality), tolerableError: Decimal6.from(round.tolerableError), sadThreshold: Decimal6.from(round.sadThreshold) });
      if (!adjustment) current.blockers.push(error);
      else outcome = { ...outcome, planningMateriality: adjustment.planningMateriality.toFixed(6), tolerableError: adjustment.tolerableError.toFixed(6), sadThreshold: adjustment.sadThreshold.toFixed(6) };
    }
    current.canProceed = !current.blockers.length;
    const assessment = assessRisk && current.canProceed && current.risk ? await riskProposal(tx, basis,
      assessRisk.accountCode, current.risk.significanceDecision === 'SIGNIFICANT', assessRisk.fraud, assessRisk) : null;
    const summary = link ? 'Change procedure ' + link.procedureId + ' risk from ' + (link.expectedRiskId ?? 'none') + ' to ' + (link.riskId ?? 'none') :
      clear ? 'Record independent Partner clearance for ' + clear.expectedAssessmentId :
      assign ? 'Assign the response to ' + (owner?.name ?? 'an unavailable owner') :
      assessment ? 'Account ' + assessment.accountCode + ' · absolute balance ' + assessment.absoluteBalance +
      ' ' + m?.currency + ' · performance materiality ' + assessment.tolerableError + ' · overall materiality ' + assessment.planningMateriality + ' · ' + assessment.ruleVersion
      : assessRisk ? 'Risk assessment requires approved materiality.' : createRisk ? 'Record ' + createRisk.significanceDecision + ' risk: ' + createRisk.description : calculate ? 'Calculate materiality from ' + calculate.benchmarkKind + '. ' + calculate.rationale : round ? 'Record Manager rounding. ' + round.rationale + ' Partner approval stays separate.' : 'Approve exact materiality ' + assessmentId;
    const preview = { requestId, requestHash, reviewBasis, canonicalInput, state: current, summary,
      materialityOutcome: current.canProceed && !createRisk && !assessRisk && !target && !link ? outcome : null, riskBandOutcome: assessment?.band ?? null };
    if (!execute) return { value: preview };
    if (!current.canProceed) throw new UiError(400, 'gate.blocked', current.blockers.join(' '));
    let resultId: string;
    let materiality = null;
    let risk = null;
    let procedure = null;
    if (link) {
      if (!linkState) throw stale();
      procedure = await appendProcedureRisk(tx, scope, actor.userId, linkState, link.riskId);
      resultId = procedure.procedureId;
      risk = current.risk;
    } else if (target) {
      if (!m) throw stale();
      if (clear) {
        const saved = await clearRiskBand(actor.userId, id, clear.expectedAssessmentId, { note: clear.note }, unit, clear.riskId);
        resultId = saved.clearanceId;
      } else {
        if (!assign || !level) throw stale();
        const saved = await assignRiskOwner(actor.userId, id, assign.riskId,
          { ownerUserId: assign.ownerUserId, ownerStaffingLevel: level }, unit, assign.expectedAssessmentId);
        resultId = saved.assignmentId;
      }
      risk = await planningRisk(tx, scope, target.riskId, m.assessmentId);
      if (risk?.assessmentId !== target.expectedAssessmentId || (clear ? risk.clearanceId : risk.ownerAssignmentId) !== resultId) throw stale();
    } else if (assessRisk) {
      if (!assessment || !m) throw stale();
      const saved = await saveRiskBand(tx, id, actor.userId, assessRisk.riskId, assessment);
      resultId = saved.assessmentId;
      risk = await planningRisk(tx, scope, assessRisk.riskId, m.assessmentId);
      if (risk?.assessmentId !== resultId || risk.band !== assessment.band) throw stale();
    } else if (createRisk) {
      risk = await identifyRisk(unit, scope, actor.userId, createRisk);
      resultId = risk.riskId;
    } else {
      if (!outcome) throw stale();
      let result: unknown;
      if (calculate) {
        if (!selected || !figures) throw stale();
        result = await savePeriodAssessment(tx, scope, actor.userId, calculate, selected, figures);
      } else if (round) {
        result = await roundMaterialityAssessment(actor.userId, id, round.assessmentId, {
          planningMateriality: outcome.planningMateriality, tolerableError: outcome.tolerableError, sadThreshold: outcome.sadThreshold,
          rationale: round.rationale, idempotencyKey: randomUUID() }, unit, 'planning');
      } else {
        if (!approve) throw invalid();
        result = await approveMaterialityAssessment(actor.userId, id, approve.assessmentId, { idempotencyKey: randomUUID() }, unit, 'planning');
      }
      resultId = z.object({ assessmentId: guid }).parse(result).assessmentId;
      materiality = await detail(tx, scope, resultId);
      if (!materiality || materiality.state !== (approve ? 'APPROVED' : 'DRAFT')) throw stale();
    }
    await requireStaffSession(tx, actor);
    if (!await authorized(tx, actor, scope, intent)) throw denied();
    const receipt = { id: randomUUID(), actorId: actor.userId, actorEpoch: actor.generation, engagementId: id, clientId: scope.clientId,
      requestId, requestHash, reviewBasis, action: intent, createdAt: new Date().toISOString(), preview,
      result: { resultId, materiality, risk, procedure, summary: link ? (link.riskId ? 'Procedure risk linked.' : 'Procedure risk removed.') : clear ? 'Partner review recorded.' : assign ? 'Risk owner assigned.' : assessment ? 'Risk assessed as ' + assessment.band + '.' : risk ? 'Risk identified.' : calculate ? 'Materiality calculated.' : round ? 'Manager rounding recorded.' : 'Materiality approved.' } };
    await tx.planningReceipt.create({ data: { ...scope, actorId: actor.userId, actorEpoch: actor.generation, requestId, requestHash, action: intent, receipt } });
    return { value: receipt };
  });
}

const emptyRiskFields={createRisk:null,assessRisk:null,assignRiskOwner:null,clearRisk:null,linkProcedureRisk:null};
const sourceAssent={requestId:guid,reviewBasis:sha,expectedRequestHash:sha,reviewed:z.literal(true)};
const sourceCalculation=z.strictObject({...sourceAssent,...pins,
  benchmarkKind:z.enum(materialityBenchmarks),destinationCode:z.null().optional(),
  ratePercent:percent,performancePercent:percent,trivialPercent:percent,rationale:z.string().trim().min(1).max(4000),
  qualitativeConsiderations:z.string().trim().max(4000).nullable().optional(),
});
const sourceRounding=z.strictObject({...sourceAssent,planningMateriality:exact,tolerableError:exact,sadThreshold:exact,
  rationale:z.string().trim().min(1).max(4000)});
const draftReceipt=z.object({
  action:z.enum(['CALCULATE_MATERIALITY','ROUND_MATERIALITY']),actorId:guid,createdAt:z.iso.datetime(),clientId:guid,engagementId:guid,
  result:z.object({resultId:guid,materiality:z.object({
    assessmentId:guid,calculationId:guid,roundingDecisionId:guid.nullable(),preparedByUserId:guid,
    state:z.literal('DRAFT'),benchmarkKind:z.enum(materialityBenchmarks),destinationCode:z.null(),currency:z.string(),
    mappingId:guid,mappingVersion:pins.expectedMappingVersion,datasetId:guid,datasetDigest:sha,policyVersion:z.string(),
    benchmarkAmount:moneySchema,ratePercent:moneySchema,performancePercent:moneySchema,trivialPercent:moneySchema,
    planningMateriality:moneySchema,tolerableError:moneySchema,sadThreshold:moneySchema,computedPlanningMateriality:moneySchema,
    computedTolerableError:moneySchema,computedSadThreshold:moneySchema,rationale:z.string(),
    qualitativeConsiderations:z.string().nullable(),roundingRationale:z.string().nullable(),roundedByUserId:guid.nullable(),
  })}),
});

// The source emits JSON decimals. Reject anything except a validated exact numeric token;
// never round through JavaScript Number. Other fields use regular escaped JSON serialization.
function sourceObject(fields:Record<string,unknown>, numeric:Record<string,string>={}) {
  return '{'+[...Object.entries(fields).map(([key,value])=>JSON.stringify(key)+':'+JSON.stringify(value)),
    ...Object.entries(numeric).map(([key,value])=>{
      if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) throw stale();
      return JSON.stringify(key)+':'+value;
    })].join(',')+'}';
}

export async function calculateSourceMateriality(actor: Actor, rawId: string, raw: unknown) {
  const id=guid.safeParse(rawId),payload=sourceCalculation.safeParse(raw);
  if (!id.success || !payload.success) throw invalid();
  const {requestId,reviewBasis,reviewed,expectedRequestHash,...input}=payload.data;
  const committed=await planningCommand(actor,id.data,{requestId,reviewBasis,reviewed,expectedRequestHash,fields:{
    ...emptyRiskFields,action:'CALCULATE_MATERIALITY',round:null,approve:null,
    calculate:{...input,destinationCode:null,qualitativeConsiderations:input.qualitativeConsiderations||null},
  }},true);
  const receipt=draftReceipt.parse(committed.value),m=receipt.result.materiality;
  if (receipt.action!=='CALCULATE_MATERIALITY'||receipt.result.resultId!==m.assessmentId||
      m.calculationId!==m.assessmentId||m.roundingDecisionId!==null) throw stale();
  const calculation=sourceObject({
    materialityAssessmentId:m.assessmentId,nativeCalculationAssessmentId:m.calculationId,
    firmId:actor.firmId,clientId:receipt.clientId,engagementId:receipt.engagementId,
    mappingVersionId:m.mappingId,datasetId:m.datasetId,datasetDigest:m.datasetDigest,benchmarkKind:m.benchmarkKind,
    destinationCode:m.destinationCode,currency:m.currency,policyVersion:m.policyVersion,createdByUserId:m.preparedByUserId,nativeRetainedAt:receipt.createdAt,
  },{
    mappingVersionNumber:m.mappingVersion,benchmarkAmount:m.benchmarkAmount,ratePercent:m.ratePercent,performancePercent:m.performancePercent,
    trivialPercent:m.trivialPercent,planningMateriality:m.planningMateriality,tolerableError:m.tolerableError,sadThreshold:m.sadThreshold,
  });
  return '{"value":{"nativeReviewedMaterialityOnly":true,"assessmentId":'+JSON.stringify(m.assessmentId)+
    ',"calculation":'+calculation+',"state":"DRAFT","route":"Awaiting independent approval.","rounding":null}}';
}

export async function roundSourceMateriality(actor: Actor, rawId:string, raw:unknown) {
  const id=guid.safeParse(rawId),payload=sourceRounding.safeParse(raw);
  if (!id.success || !payload.success) throw invalid();
  if (!actor.staff) throw denied();
  const assessment=await runUnitOfWork(async ({client:tx})=>{
    await requireStaffSession(tx,actor);
    const row=await tx.materialityAssessment.findFirst({where:{id:id.data,firmId:actor.firmId,periodMappingId:{not:null}},
      select:{firmId:true,clientId:true,engagementId:true}});
    if (!row || !await planningCapability(tx,actor.userId,'ENGAGEMENT_READ',row)) throw denied();
    return row;
  });
  const {requestId,reviewBasis,reviewed,expectedRequestHash,...input}=payload.data;
  const committed=await planningCommand(actor,assessment.engagementId,{requestId,reviewBasis,reviewed,expectedRequestHash,fields:{
    ...emptyRiskFields,action:'ROUND_MATERIALITY',calculate:null,approve:null,round:{assessmentId:id.data,...input},
  }},true);
  const receipt=draftReceipt.parse(committed.value),m=receipt.result.materiality;
  if (receipt.action!=='ROUND_MATERIALITY'||receipt.result.resultId!==m.assessmentId||
      !m.roundingDecisionId||m.roundedByUserId!==actor.userId||!m.roundingRationale) throw stale();
  const sc={firmId:actor.firmId,clientId:receipt.clientId,engagementId:receipt.engagementId};
  const adjusted={planningMateriality:m.planningMateriality,tolerableError:m.tolerableError,sadThreshold:m.sadThreshold};
  const computed={planningMateriality:m.computedPlanningMateriality,tolerableError:m.computedTolerableError,sadThreshold:m.computedSadThreshold};
  const {adjustment}=evaluatePracticalRounding({
    planningMateriality:Decimal6.from(computed.planningMateriality),tolerableError:Decimal6.from(computed.tolerableError),
    sadThreshold:Decimal6.from(computed.sadThreshold),
  },{
    planningMateriality:Decimal6.from(adjusted.planningMateriality),tolerableError:Decimal6.from(adjusted.tolerableError),
    sadThreshold:Decimal6.from(adjusted.sadThreshold),
  });
  if (!adjustment) throw stale();
  const decision=sourceObject({...sc,nativeRoundingAssessmentId:m.roundingDecisionId,nativeCalculationAssessmentId:m.calculationId,
    sourceAssessmentId:id.data,effectiveAssessmentId:m.assessmentId,rationale:m.roundingRationale,policyVersion:m.policyVersion,
    decidedByUserId:m.roundedByUserId,nativeRetainedAt:receipt.createdAt},{
    computedPlanningMateriality:computed.planningMateriality,computedTolerableError:computed.tolerableError,computedSadThreshold:computed.sadThreshold,
    adjustedPlanningMateriality:adjusted.planningMateriality,adjustedTolerableError:adjusted.tolerableError,adjustedSadThreshold:adjusted.sadThreshold,
    planningDeltaPercent:adjustment.planningDeltaPercent,tolerableDeltaPercent:adjustment.tolerableDeltaPercent,
    sadDeltaPercent:adjustment.sadDeltaPercent,
  });
  const effective=sourceObject({...sc,id:m.assessmentId,actorId:m.preparedByUserId,benchmarkSource:m.benchmarkKind,benchmarkVersion:m.policyVersion,
    rationale:m.rationale,qualitativeConsiderations:m.qualitativeConsiderations,status:m.state,nativeRetainedAt:receipt.createdAt},{
    benchmarkAmount:m.benchmarkAmount,rateApplied:m.ratePercent,overallMateriality:adjusted.planningMateriality,
    performanceMateriality:adjusted.tolerableError,clearlyTrivialThreshold:adjusted.sadThreshold,
  });
  return '{"value":{"nativeReviewedMaterialityOnly":true,"effectiveAssessmentId":'+JSON.stringify(m.assessmentId)+
    ',"decision":'+decision+',"effectiveAssessment":'+effective+',"state":"DRAFT"}}';
}

export async function recordSourceProcedureRisk(actor: Actor, rawId: string, raw: unknown) {
  const id=guid.safeParse(rawId);
  const payload=z.strictObject({...sourceAssent,riskId:guid.nullable(),expectedRiskId:guid.nullable()}).safeParse(raw);
  if (!id.success || !payload.success) throw invalid();
  if (!actor.staff) throw denied();
  const procedure=await runUnitOfWork(async ({client:tx})=>{
    await requireStaffSession(tx,actor);
    const query = { where: { id: id.data, firmId: actor.firmId }, select: { firmId: true, clientId: true, engagementId: true } } as const;
    const retained = await tx.retainedAuditProcedure.findFirst(query);
    const native = await tx.auditWorkprogramProcedure.findFirst(query);
    if (native && retained) throw denied();
    const row = native ?? retained;
    if (!row || !await planningCapability(tx,actor.userId,'ENGAGEMENT_READ',row)) throw denied();
    return row;
  });
  const {riskId,expectedRiskId,...assent}=payload.data;
  await planningCommand(actor,procedure.engagementId,{...assent,fields:{
    ...emptyRiskFields,action:'LINK_PROCEDURE_RISK',calculate:null,round:null,approve:null,
    linkProcedureRisk:{procedureId:id.data,riskId,expectedRiskId},
  }},true);
  return {value:true};
}
