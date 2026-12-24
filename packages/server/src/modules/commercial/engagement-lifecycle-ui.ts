import { Prisma } from '../../generated/prisma/client.js';
import { activeGrants, planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiServiceRoute } from '../../platform/ui-scope.js';
import { lifecycleTrialBalanceAccepted, procedurePlanDigest } from '../fieldwork/public.js';
import { planningBasis, workflowEvidenceGate } from '../governance/public.js';
import { canWorkOnEngagement, nativeEngagementProgress } from '../practice/public.js';
import { commercialOnboardingCleared, paidAdvance } from './activation-evidence.js';
import { isCurrentUnconditionalAcceptance } from './client-acceptance-ui.js';
import { hasCurrentLetterAcceptance } from './engagement-letter-terms-ui.js';
import { latestEngagementRiskDecision } from './engagement-risk-evidence.js';
import { progressPageIndex, progressUnsupported, visibleProgressRows } from './progress-page-scope.js';
import { resolveProposal } from './onboarding-readiness.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { latestQuotation } from './quotation-evidence.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string; engagementId: string };
const denied = () => new UiError(403, 'scope.denied', 'Engagement unavailable.');
const unsupported = () => new UiError(409, 'lifecycle.evidence-unsupported', 'This engagement does not have a supported lifecycle projection.');
const commercialStates = new Set(['LEAD_INGESTION', 'PROPOSAL_GENERATION', 'DUAL_KEY_PENDING', 'ADVANCE_BILLING']);
const restricted = 'Some engagement readiness details are restricted to firm-wide management.';

export async function canViewDetails(tx: Tx | typeof db, actor: Actor, at: Date) {
  const identity = await tx.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } });
  if (!identity?.active || !['APPROVER', 'REVIEWER'].includes(identity.role)) return false;
  return (await activeGrants(tx, actor.userId, 'ENGAGEMENT_READ', at))
    .some(grant => grant.firmId === actor.firmId && grant.clientId === null && grant.engagementId === null);
}

async function canRead(tx: Tx | typeof db, actor: Actor, scope: Scope, at: Date) {
  return actor.staff && await planningCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope, at);
}

const summary = (canonicalStage: string, stageLabel: string, stageIndex: number, blockedReasons: string[],
  responsibleRole: string, deepLink: string) => ({
  canonicalStage, stageLabel, stageIndex, blockedReasons, responsibleRole, deepLink,
  complianceCountdownDays: null, isArchived: false, isLegacyUnverified: false, complianceWarning: null,
  localArchiveState: null, providerProtectionState: null,
});

async function snapshot(tx: Tx, actor: Actor, engagementId: string, requireWork = false) {
  const at = new Date();
  const { firmId } = actor;
  const engagement = await tx.engagement.findFirst({
    where: { firmId, id: engagementId }, include: { client: { select: { name: true, legalName: true, commercialName: true, inputGeneration: true } } },
  });
  if (!engagement) throw denied();
  const { clientId, client, serviceRoute, periodStart, periodEnd } = engagement;
  const scope = { firmId, clientId, engagementId };
  if (!await canRead(tx, actor, scope, at) || (requireWork && !await canWorkOnEngagement(tx, actor, scope))) throw denied();
  // Older records without an exact service and period remain unclassifiable.
  const unsupportedReport = { scope, details: false, report: null, acceptedTrialBalance: false };
  if (!serviceRoute || !periodStart || !periodEnd || periodStart > periodEnd) return unsupportedReport;
  const activation = await tx.engagementActivation.findFirst({ where: scope, select: {
    id: true, actorId: true, engagementGeneration: true, resultGeneration: true, reviewBasis: true, activatedAt: true,
    acceptanceDecisionId: true,
  } });
  const fieldwork = requireWork && engagement.state === 'FIELDWORK_EXECUTION';
  if (!fieldwork && engagement.state !== 'PORTAL_ACTIVE_PLANNING' && (!commercialStates.has(engagement.state) || activation))
    return unsupportedReport;

  const details = await canViewDetails(tx, actor, at);
  const project = (value: ReturnType<typeof summary>, acceptedTrialBalance = false) => ({
    scope, details, acceptedTrialBalance, clientName: client.commercialName ?? client.legalName ?? client.name,
    periodStart: periodStart.toISOString().slice(0, 10), periodEnd: periodEnd.toISOString().slice(0, 10),
    report: {
      engagementId, clientId, clientName: client.legalName ?? client.name,
      serviceRoute: uiServiceRoute(engagement), summary: value, evaluatedAtUtc: at.toISOString(),
    },
  });

  if (fieldwork) {
    // This bridge is limited to a directly commenced legacy financial audit. The
    // activated source workflow also needs exact current accounting acceptance.
    // Do not infer that from a finalized legacy import or from a stored stage.
    if (serviceRoute !== 'FinancialStatementAudit' || activation ||
        await tx.engagementFeeAgreement.findFirst({ where: { firmId, practiceClientId: clientId, engagementId }, select: { id: true } }))
      return unsupportedReport;
    const [start, duplicate] = await tx.engagementTransition.findMany({
      where: { engagementId, version: engagement.version - 1 },
      select: { command: true, fromState: true, toState: true, evidence: true }, take: 2,
    });
    if (!start || duplicate ||
        !((start.command === 'START_FIELDWORK' && start.fromState === 'PORTAL_ACTIVE_PLANNING') ||
          (start.command === 'REAPPROVE_PLAN' && start.fromState === 'FIELDWORK_EXECUTION')) ||
        start.toState !== 'FIELDWORK_EXECUTION' || !start.evidence || typeof start.evidence !== 'object' ||
        Array.isArray(start.evidence)) return unsupportedReport;
    // Legacy starts only pinned the publication and assessment. Never relabel a
    // versioned approval with the engagement's subsequently edited scope.
    const approved = start.evidence['planningApproval'];
    if (approved !== undefined && (!approved || typeof approved !== 'object' || Array.isArray(approved) ||
        approved['schemaVersion'] !== 1 || approved['firmId'] !== firmId || approved['clientId'] !== clientId ||
        approved['engagementId'] !== engagementId || approved['serviceRoute'] !== serviceRoute ||
        (approved['serviceProfileId'] ?? null) !== engagement.serviceProfileId ||
        approved['periodStart'] !== periodStart.toISOString().slice(0, 10) ||
        approved['periodEnd'] !== periodEnd.toISOString().slice(0, 10) ||
        (approved['procedurePlanDigest'] !== undefined && approved['procedurePlanDigest'] !== await procedurePlanDigest(tx, scope))))
      return unsupportedReport;
    const { assessment, publication, ready } = await planningBasis(tx, engagementId);
    if (!ready || !assessment || !publication || assessment.firmId !== firmId || assessment.clientId !== clientId ||
        publication.firmId !== firmId || publication.clientId !== clientId ||
        start.evidence['approvedMaterialityAssessmentId'] !== assessment.id ||
        start.evidence['publicationId'] !== publication.id) return unsupportedReport;
    const gate = await workflowEvidenceGate(tx, scope, actor.userId);
    if (gate?.command !== 'SUBMIT_FOR_REVIEW') return unsupportedReport;
    return project(summary('FIELDWORK_EXECUTION', 'Fieldwork Execution', 6, gate.unmet,
      'SeniorAuditor', `/app/engagements/${engagementId}/audit-fieldwork`));
  }

  if (engagement.state === 'PORTAL_ACTIVE_PLANNING') {
    // Only the bounded early planning workflow is supported here. A mutable stage label
    // cannot establish activation, or exclude authoritative later evidence.
    // A fact about the client that changed since then asks for a new decision, which commercialOnboardingCleared checks.
    if (!activation || activation.resultGeneration !== engagement.version ||
        activation.resultGeneration !== activation.engagementGeneration + 1) return unsupportedReport;
    const transition = await tx.engagementTransition.findFirst({
      where: { engagementId, actorId: activation.actorId, command: 'ACTIVATE_PORTAL',
        toState: 'PORTAL_ACTIVE_PLANNING', fromState: { in: [...commercialStates] },
        createdAt: activation.activatedAt, version: activation.engagementGeneration,
        AND: [{ evidence: { path: ['activationId'], equals: activation.id } },
          { evidence: { path: ['reviewBasis'], equals: activation.reviewBasis } },
          { evidence: { path: ['acceptanceDecisionId'], equals: activation.acceptanceDecisionId } }] }, select: { id: true },
    });
    // The portal-access helper exempts historical clients without an intent. This
    // projection requires the positive, exact activated intent as well as clearance.
    if (!transition || !await tx.clientPortalIntent.findFirst({
      where: { firmId, clientId, activatedEngagementId: engagementId }, select: { activatedEngagementId: true },
    }) || !await commercialOnboardingCleared(tx, scope)) return unsupportedReport;
    const laterEvidence = await Promise.all([
      // A queued/parsing legacy upload has not reached accounting source acceptance.
      // Any publication or non-transient import is a different evidence model: do not
      // infer acceptance or approval from its presence, state, or mapping.
      tx.tbImport.findFirst({ where: { ...scope, status: { notIn: ['QUEUED', 'PARSING'] } }, select: { id: true } }),
      tx.balancePublication.findFirst({ where: scope, select: { id: true } }),
      tx.planningReceipt.findFirst({ where: scope, select: { requestId: true } }),
      tx.materialityAssessment.findFirst({ where: scope, select: { id: true } }),
      tx.retainedAuditProcedure.findFirst({ where: scope, select: { id: true } }),
    ]);
    if (laterEvidence.some(Boolean)) return unsupportedReport;
    const acceptedTrialBalance = details && await lifecycleTrialBalanceAccepted(tx, actor, scope, periodStart, periodEnd);
    const holds = details
      ? (await tx.engagementHold.findMany({ where: { ...scope, releasedAt: null }, select: { reason: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 98 })).map(hold => `Open hold: ${hold.reason}`.slice(0, 2000))
      : [];
    return project(summary('PORTAL_ACTIVE_PLANNING', 'Portal Active & Planning', 5, [...holds,
      ...(acceptedTrialBalance ? [] : ['Trial balance intake and acceptance required']),
      'Materiality calculation and formal Partner planning approval required'],
      'AuditManager', `/app/engagements/${engagementId}/audit-plan`), acceptedTrialBalance);
  }

  const proposal = await resolveProposal(tx, engagement);
  const risk = await latestEngagementRiskDecision(tx, firmId, engagement);
  const riskCurrent = risk?.decision === 'Accepted' && risk.decidedAt !== null && risk.decidedByUserId !== null &&
    !risk.conditions?.trim() && risk.generation === client.inputGeneration &&
    (!risk.opportunityId || !proposal || proposal.opportunityId === risk.opportunityId);
  const accepted = proposal?.sentAt && proposal.status === 'ACCEPTED' && await isCurrentAcceptedResponse(tx, firmId, proposal);

  if (proposal && accepted && risk && riskCurrent) {
    const blockers: string[] = [];
    if (details) {
      const holds = await tx.engagementHold.findMany({
        where: { ...scope, releasedAt: null }, select: { reason: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 96,
      });
      for (const h of holds) blockers.push(`Open hold: ${h.reason}`.slice(0, 2000));
    } else if (await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } })) {
      blockers.push(restricted);
    }
    const quote = await latestQuotation(tx, firmId, proposal.id);
    const letter = quote && await tx.commercialDocument.findFirst({
      where: { firmId, proposalId: proposal.id, acceptanceDecisionId: risk.id,
        quotationVersionId: quote.id, kind: 'ENGAGEMENT_LETTER' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    if (!letter) blockers.push('Issue the Engagement Letter for the current accepted offer');
    else if (!await hasCurrentLetterAcceptance(tx, firmId, proposal.id, letter.id, risk.id))
      blockers.push('Record separate client agreement to the exact Partner-authorized engagement letter');
    const agreement = await tx.engagementFeeAgreement.findFirst({
      where: { firmId, proposalId: proposal.id, practiceClientId: clientId },
      include: { proposal: true, milestones: true },
    });
    if (!agreement) blockers.push('Create the fee agreement and its 50% advance milestone');
    else if (agreement.engagementId !== engagementId) blockers.push('Link the fee agreement to this engagement');
    if (!agreement || !quote || agreement.quotationVersionId !== quote.id || !await paidAdvance(tx, agreement))
      blockers.push('50% advance invoice payment allocation required to activate portal onboarding');
    return project(summary('ADVANCE_BILLING', 'Advance Billing & Payment', 4, blockers.slice(0, 100), 'FinanceManager', '/app/finance'));
  }

  if (proposal?.sentAt && ['SENT', 'ACCEPTED', 'DECLINED'].includes(proposal.status)) {
    const blockers: string[] = [];
    if (!riskCurrent) blockers.push('Unconditional Partner risk acceptance decision required');
    if (proposal.status === 'DECLINED')
      blockers.push('The client declined the dispatched proposal; revise and resend or close the opportunity.');
    else if (proposal.status !== 'ACCEPTED') blockers.push('Client commercial acceptance of proposal required');
    else if (!accepted)
      blockers.push('Client acceptance does not cite the current dispatched offer or quotation revision; re-record acceptance against the exact current offer.');
    return project(summary('DUAL_KEY_PENDING', 'Dual-Key Acceptance Pending', 3, blockers, 'EngagementPartner', `/app/assessments/${clientId}`));
  }

  const opportunities = await tx.opportunity.findMany({
    where: { firmId, acceptanceClientId: clientId, serviceRoute, periodStart, periodEnd, stage: { not: 'LOST' } },
    select: { id: true }, take: 2,
  });
  const exact = opportunities.length === 1 ? opportunities[0] : undefined;
  if (!exact || !await isCurrentUnconditionalAcceptance(tx, firmId, exact.id)) {
    const reasons = [exact
      ? 'A current unconditional Partner acceptance or continuance decision for this exact opportunity is required before proposal or quotation preparation.'
      : opportunities.length === 0
        ? 'A confirmed discovery opportunity for this client, service route, and reporting period is required before professional acceptance or commercial work.'
        : 'More than one discovery opportunity matches this client, service route, and reporting period; resolve the exact scope before continuing.'];
    // The existing assessment screen can render the single exact opportunity. Only a detailed
    // viewer gets the scoped opportunity link; the later authorization check can redact it.
    return project(summary('LEAD_INGESTION', opportunities.length === 0 ? 'Lead Discovery & Client Acceptance' : 'Client Acceptance & Continuance',
      1, reasons, exact ? 'Partner' : 'RelationshipManager',
      exact ? `/app/clients/${clientId}/assessment?opportunityId=${exact.id}` : '/app/practice/leads'));
  }
  return project(summary('PROPOSAL_GENERATION', 'Proposal Generation', 2,
    ['Commercial proposal preparation and dispatch required'], 'CommercialManager', `/app/clients/${clientId}`));
}

/** Read-only compatible commercial projection; does not authorize or carry out a lifecycle action. */
export async function engagementLifecycle(actor: Actor, engagementId: string) {
  const value = await db.$transaction(tx => snapshot(tx, actor, engagementId), {
    isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000,
  });
  const at = new Date();
  if (!await canRead(db, actor, value.scope, at)) throw denied();
  if (!value.report) throw unsupported();
  if (value.acceptedTrialBalance) await requireStaffSession(db, actor);
  if (!value.details || !await canViewDetails(db, actor, at)) {
    const { summary } = value.report;
    if (summary.blockedReasons.length) summary.blockedReasons = [restricted];
    summary.deepLink = '';
  }
  return value.report;
}

export const progressRead = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 };
export async function progressSnapshot(tx: Tx, actor: Actor, engagementId: string) {
  const view = await snapshot(tx, actor, engagementId, true);
  const { report, scope } = view;
  if (!report || report.serviceRoute !== 'FinancialStatementAudit' || report.summary.stageIndex > 6) return { scope, result: null };
  const { summary } = report;
  const openHold = !!await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } });
  const blockers = summary.blockedReasons;
  const gates = blockers.length ? [...blockers] : [summary.stageLabel + ' must finish before the report is released.'];
  if (openHold && !blockers.some(reason => reason.startsWith('Open hold: '))) gates.push('An engagement hold remains open.');
  const safeGates = blockers.length ? [restricted] : [...gates];
  if (openHold && blockers.length) safeGates.push('An engagement hold remains open.');
  const workload = await nativeEngagementProgress(tx, scope, gates.length > 0);
  if (!workload) return { scope, result: null };
  return { scope, result: { report, details: view.details, acceptedTrialBalance: view.acceptedTrialBalance, workload, gates, safeGates,
    clientName: view.clientName, periodStart: view.periodStart, periodEnd: view.periodEnd } };
}

type ProgressSnapshot = Awaited<ReturnType<typeof progressSnapshot>>;
export function renderProgress(value: ProgressSnapshot, detailed: boolean, includeSteps: boolean) {
  if (!value.result) throw progressUnsupported();
  const { report, workload, clientName, periodStart, periodEnd } = value.result;
  const { summary, engagementId, clientId, serviceRoute, evaluatedAtUtc } = report;
  const { canonicalStage, stageLabel, stageIndex, responsibleRole } = summary;
  const { task, ...figures } = workload;
  const gates = detailed ? value.result.gates : value.result.safeGates;
  if (gates.length > 50) throw progressUnsupported();
  return {
    engagementId, clientId, clientName, serviceRoute, periodStart, periodEnd, lifecycleRoute: true,
    phase: stageIndex <= 4 ? 'Client onboarding' : stageIndex === 5 ? 'Audit planning' : 'Audit fieldwork',
    stageLabel, stageIndex, canonicalStage, evaluationComplete: true, ...figures, steps: includeSteps ? figures.steps : [],
    gates, disclosure: null, responsibleRole, nextAction: task ? task.action : gates[0],
    nextActionLink: task ? task.link : detailed ? summary.deepLink : '/app/engagements/' + engagementId, evaluatedAtUtc,
  };
}

/** The native audit tracker reads one consistent workload, then revalidates both scopes and detail visibility. */
export async function engagementProgress(actor: Actor, engagementId: string) {
  const value = await db.$transaction(tx => progressSnapshot(tx, actor, engagementId), progressRead);
  const detailed = await db.$transaction(async tx => {
    const at = new Date();
    if (!await canRead(tx, actor, value.scope, at) || !await canWorkOnEngagement(tx, actor, value.scope)) throw denied();
    return !!value.result?.details && await canViewDetails(tx, actor, at);
  }, progressRead);
  return renderProgress(value, detailed, true);
}

/** Summary pages share the single-engagement projection and never emit the task list or silently trim the total. */
export async function engagementProgressPage(actor: Actor, rawPage: unknown, clientId?: string) {
  const page = progressPageIndex(rawPage), pageSize = clientId ? 50 : 10;
  const { rows, snapshots } = await db.$transaction(async tx => {
    const rows = await visibleProgressRows(tx, actor, clientId);
    const snapshots: ProgressSnapshot[] = [];
    for (const row of rows.slice(page * pageSize, (page + 1) * pageSize))
      snapshots.push(await progressSnapshot(tx, actor, row.id));
    return { rows, snapshots };
  }, progressRead);
  const details = await db.$transaction(async tx => {
    // Recheck the whole visible set, not just returned rows. A revoked off-page grant
    // can change the total, positions, and whether this page may disclose anything.
    const fresh = await visibleProgressRows(tx, actor, clientId);
    if (fresh.length !== rows.length || fresh.some((row, i) => row.id !== rows[i]?.id ||
        row.clientId !== rows[i]?.clientId || row.periodEnd?.getTime() !== rows[i]?.periodEnd?.getTime()))
      throw new UiError(409, 'scope.changed', 'Progress scope changed. Refresh to try again.');
    return canViewDetails(tx, actor, new Date());
  }, progressRead);
  const items = snapshots.map(value => renderProgress(value, !!value.result?.details && details, false));
  return { items, total: rows.length, page, pageSize };
}
