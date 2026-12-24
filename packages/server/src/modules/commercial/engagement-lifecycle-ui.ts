import { Prisma } from '../../generated/prisma/client.js';
import { activeGrants, planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiServiceRoute } from '../../platform/ui-scope.js';
import { lifecycleTrialBalanceAccepted } from '../fieldwork/public.js';
import { workflowEvidenceGate } from '../governance/public.js';
import { canWorkOnEngagement, nativeEngagementProgress } from '../practice/public.js';
import { commercialOnboardingCleared, paidAdvance } from './activation-evidence.js';
import { auditStageSummary, isAuditStage } from './audit-stage-summary.js';
import { isCurrentUnconditionalAcceptance } from './client-acceptance-ui.js';
import { hasCurrentLetterAcceptance } from './engagement-letter-terms-ui.js';
import { latestEngagementRiskDecision } from './engagement-risk-evidence.js';
import { progressPageIndex, visibleProgressRows } from './progress-page-scope.js';
import { resolveProposal } from './onboarding-readiness.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { latestQuotation } from './quotation-evidence.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string; engagementId: string };
const denied = () => new UiError(403, 'scope.denied', 'Engagement unavailable.');
const unsupported = () => new UiError(409, 'lifecycle.evidence-unsupported', 'This engagement does not have a supported lifecycle projection.');
const commercialStates = new Set(['LEAD_INGESTION', 'PROPOSAL_GENERATION', 'DUAL_KEY_PENDING', 'ADVANCE_BILLING']);
const isHoldReason = (reason: string) => reason.startsWith('Open hold: ');
const withoutHoldReasons = (reasons: readonly string[]) => reasons.filter(reason => !isHoldReason(reason));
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

type Summary = { canonicalStage: string; stageLabel: string; stageIndex: number; blockedReasons: string[]; responsibleRole: string; deepLink: string;
  complianceCountdownDays: number | null; isArchived: boolean; isLegacyUnverified: boolean; complianceWarning: string | null;
  localArchiveState: string | null; providerProtectionState: string | null };
const summary = (canonicalStage: string, stageLabel: string, stageIndex: number, blockedReasons: string[],
  responsibleRole: string, deepLink: string): Summary => ({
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
  const about = { engagementId, clientId, clientName: client.commercialName ?? client.legalName ?? client.name, serviceRoute: uiServiceRoute(engagement),
    periodStart: periodStart?.toISOString().slice(0, 10) ?? '', periodEnd: periodEnd?.toISOString().slice(0, 10) ?? '', evaluatedAtUtc: at.toISOString() };
  const unsupportedReport = { scope, about, details: false, team: false, report: null, acceptedTrialBalance: false };
  if (!serviceRoute || !periodStart || !periodEnd || periodStart > periodEnd) return unsupportedReport;
  const activation = await tx.engagementActivation.findFirst({ where: scope, select: {
    id: true, actorId: true, engagementGeneration: true, resultGeneration: true, reviewBasis: true, activatedAt: true,
    acceptanceDecisionId: true,
  } });
  const audit = serviceRoute === 'FinancialStatementAudit' && isAuditStage(engagement.state);
  if (!audit && engagement.state !== 'PORTAL_ACTIVE_PLANNING' && (!commercialStates.has(engagement.state) || activation))
    return unsupportedReport;

  const details = await canViewDetails(tx, actor, at);
  const project = (value: ReturnType<typeof summary>, acceptedTrialBalance = false, team = false) => ({
    scope, about, details, team, acceptedTrialBalance,
    report: {
      engagementId, clientId, clientName: client.legalName ?? client.name,
      serviceRoute: uiServiceRoute(engagement), summary: value, evaluatedAtUtc: at.toISOString(),
    },
  });

  // Once the audit runs, its own team sees what is still open: they are the people who close it. The reason of a hold
  // stays with firm-wide management.
  const team = async () => requireWork || await canWorkOnEngagement(tx, actor, scope);
  const openHolds = async () => details
    ? (await tx.engagementHold.findMany({ where: { ...scope, releasedAt: null }, select: { reason: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 48 })).map(hold => `Open hold: ${hold.reason}`.slice(0, 2000))
    : [];
  if (audit) {
    const stage = await auditStageSummary(tx, scope, engagement.state, actor.userId, at);
    if (!stage) return unsupportedReport;
    return project({ ...stage, blockedReasons: [...await openHolds(), ...stage.blockedReasons] }, false, await team());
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
    if (laterEvidence.some(Boolean)) {
      if (serviceRoute !== 'FinancialStatementAudit') return unsupportedReport;
      const gate = await workflowEvidenceGate(tx, scope, actor.userId);
      return project(summary('PORTAL_ACTIVE_PLANNING', 'Portal Active & Planning', 5, [...await openHolds(), ...(gate?.unmet ?? []).slice(0, 48)],
        'AuditManager', `/app/engagements/${engagementId}/audit-plan`), false, await team());
    }
    const acceptedTrialBalance = details && await lifecycleTrialBalanceAccepted(tx, actor, scope, periodStart, periodEnd);
    return project(summary('PORTAL_ACTIVE_PLANNING', 'Portal Active & Planning', 5, [...await openHolds(),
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
  const firmWide = value.details && await canViewDetails(db, actor, at);
  const team = value.team && await canWorkOnEngagement(db, actor, value.scope);
  const { summary } = value.report;
  if (!firmWide) summary.blockedReasons = team ? withoutHoldReasons(summary.blockedReasons) : summary.blockedReasons.length ? [restricted] : [];
  if (!firmWide && !team) summary.deepLink = '';
  return value.report;
}

const phases = ['Audit planning', 'Audit fieldwork', 'Manager review', 'Partner sign-off', 'Report and delivery'];
export const progressRead = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30_000 };
export async function progressSnapshot(tx: Tx, actor: Actor, engagementId: string) {
  const { report, scope, about, team, details, acceptedTrialBalance } = await snapshot(tx, actor, engagementId, true);
  const audit = about.serviceRoute === 'FinancialStatementAudit';
  if (audit && !report) return { scope, about, result: null };
  // Other services have no audit stages. Their task plan is their progress.
  const stage = audit && report ? report.summary : null;
  const openHold = !!await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } });
  const blockers = stage?.blockedReasons ?? [];
  const gates = blockers.length ? [...blockers]
    : !stage ? ['The engagement is still open.']
    : stage.isArchived ? []
    : stage.stageIndex === 10 ? ['The file closes when the time to complete it is over.']
    : [stage.stageLabel + ' must finish before the report is released.'];
  if (openHold && !blockers.some(isHoldReason)) gates.push('An engagement hold remains open.');
  const safeGates = !blockers.length || team ? withoutHoldReasons(gates) : [restricted];
  if (openHold && blockers.length && !safeGates.includes('An engagement hold remains open.')) safeGates.push('An engagement hold remains open.');
  const workload = await nativeEngagementProgress(tx, scope, gates.length > 0);
  return { scope, about, result: workload && { stage, details, team, acceptedTrialBalance, workload, gates, safeGates } };
}

const phaseNames: Readonly<Record<string, string>> = { CLIENT_ONBOARDING: 'Client onboarding', AUDIT_PLANNING: 'Planning', AUDIT_FIELDWORK: 'Fieldwork',
  MANAGER_REVIEW: 'Manager review', PARTNER_SIGNOFF: 'Partner sign-off', REPORT_DELIVERY: 'Report and delivery', ARCHIVE_CLOSE: 'Archive and close' };
const unavailable = 'The recorded work of this engagement does not allow a percentage. Open the engagement to see its tasks and steps.';

type ProgressSnapshot = Awaited<ReturnType<typeof progressSnapshot>>;
export function renderProgress({ about, result }: ProgressSnapshot, detailed: boolean, includeSteps: boolean) {
  const home = '/app/engagements/' + about.engagementId;
  // An engagement without a figure stays in the list. One such engagement must not hide the others.
  if (!result) return { ...about, lifecycleRoute: false, phase: 'Stage unavailable', stageLabel: null, stageIndex: null, canonicalStage: null,
    evaluationComplete: false, percentComplete: null, applicableRequired: 0, completedRequired: 0, pendingRequired: 0, blockedRequired: 0, notApplicable: 0,
    optionalApplicable: 0, optionalCompleted: 0, gateOpen: true, gates: [unavailable], disclosure: null, responsibleName: null, responsibleRole: null,
    nextDueDate: null, nextAction: null, nextActionLink: home, steps: [] };
  const { stage, workload, team } = result;
  const { task, ...figures } = workload;
  const gates = (detailed ? result.gates : result.safeGates).slice(0, 50);
  const nextPhase = figures.steps.find(step => step.state === 'PENDING' || step.state === 'BLOCKED')?.phase;
  return {
    ...about, lifecycleRoute: !!stage,
    phase: stage ? stage.stageIndex <= 4 ? 'Client onboarding' : phases[stage.stageIndex - 5] ?? 'Archive and close'
      : nextPhase ? phaseNames[nextPhase] ?? 'Task plan' : figures.applicableRequired ? 'Task plan complete' : 'No task plan adopted',
    stageLabel: stage?.stageLabel ?? null, stageIndex: stage?.stageIndex ?? null, canonicalStage: stage?.canonicalStage ?? null,
    evaluationComplete: true, ...figures, steps: includeSteps ? figures.steps : [],
    gates, disclosure: null, responsibleRole: stage?.responsibleRole ?? null, nextAction: task ? task.action : gates[0] ?? null,
    nextActionLink: task ? task.link : stage && (detailed || team) ? stage.deepLink : home,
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
