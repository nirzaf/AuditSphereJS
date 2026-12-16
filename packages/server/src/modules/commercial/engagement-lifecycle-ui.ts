import { Prisma } from '../../generated/prisma/client.js';
import { activeGrants, planningCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiServiceRoute } from '../../platform/ui-scope.js';
import { paidAdvance } from './activation-evidence.js';
import { isCurrentUnconditionalAcceptance } from './client-acceptance-ui.js';
import { hasCurrentLetterAcceptance } from './engagement-letter-terms-ui.js';
import { latestEngagementRiskDecision } from './engagement-risk-evidence.js';
import { resolveProposal } from './onboarding-readiness.js';
import { isCurrentAcceptedResponse } from './proposal-response-evidence.js';
import { latestQuotation } from './quotation-evidence.js';

type Tx = Prisma.TransactionClient;
type Actor = StaffSessionActor;
type Scope = { firmId: string; clientId: string; engagementId: string };
const denied = () => new UiError(403, 'scope.denied', 'Engagement unavailable.');
const unsupported = () => new UiError(409, 'lifecycle.evidence-unsupported', 'This engagement does not have a supported commercial lifecycle projection.');
const commercialStates = new Set(['LEAD_INGESTION', 'PROPOSAL_GENERATION', 'DUAL_KEY_PENDING', 'ADVANCE_BILLING']);
const restricted = 'Some engagement readiness details are restricted to firm-wide management.';

async function canViewDetails(tx: Tx | typeof db, actor: Actor, at: Date) {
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

async function snapshot(tx: Tx, actor: Actor, engagementId: string) {
  const at = new Date();
  const { firmId } = actor;
  const engagement = await tx.engagement.findFirst({
    where: { firmId, id: engagementId }, include: { client: { select: { name: true, legalName: true, inputGeneration: true } } },
  });
  if (!engagement) throw denied();
  const { clientId, client, serviceRoute, periodStart, periodEnd } = engagement;
  const scope = { firmId, clientId, engagementId };
  if (!await canRead(tx, actor, scope, at)) throw denied();
  // This initial slice cannot infer later stages from a retained activation, or classify older
  // records whose exact service/period is missing. Refuse rather than show a misleading step.
  if (!serviceRoute || !periodStart || !periodEnd || periodStart > periodEnd || !commercialStates.has(engagement.state) ||
      await tx.engagementActivation.findFirst({ where: scope, select: { id: true } })) return { scope, details: false, report: null };

  const details = await canViewDetails(tx, actor, at);
  const project = (value: ReturnType<typeof summary>) => ({
    scope, details, report: {
      engagementId, clientId, clientName: client.legalName ?? client.name,
      serviceRoute: uiServiceRoute(engagement), summary: value, evaluatedAtUtc: at.toISOString(),
    },
  });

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
  if (!value.details || !await canViewDetails(db, actor, at)) {
    const { summary } = value.report;
    if (summary.blockedReasons.length) summary.blockedReasons = [restricted];
    summary.deepLink = '';
  }
  return value.report;
}
