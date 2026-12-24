import { completionFailure } from '../../platform/observability/completion.js';
import { normalizedRequestHash } from '../../platform/idempotency.js';
import { accountingBasis, planningScope, priorSourceForComparison } from './plan-source.js';
import { planReportingProfile, previousReportingProfile, type PlanReportingProfile, type ReportingBlocker } from './plan-reporting.js';
import { priorLetterForComparison } from './plan-mandate.js';
import { planningBasis } from './planning-basis.js';
import { lifecycleRiskEvidence } from './lifecycle-risk-evidence.js';
import { partnerAssignmentAt } from './partner-authority.js';
import { reportWithdrawable } from './report-withdrawal.js';
import { serviceIndependenceBlockers } from './service-independence.js';
import { overdueFeeBlocker } from './overdue-fees.js';
import {
  acceptedPeriodBalance, supplementalPlanning,
  describeGate,
  evaluateWorkprogramGate,
  loadWorkprogramReadiness, type PlanWorkprogram, procedurePlanDigest, qualitativeRiskPlanDigest,
  nativeBankCompletionEvidence,
  nativeDifferenceCompletionEvidence,
  nativeGoingConcernCompletionEvidence,
  unresolvedReviewNotes,
} from '../fieldwork/public.js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { lifecycleCommandSchema, lifecycleCommands, lifecycleTerminalOutcomes } from '@auditsphere/contracts';
import { hasCapability, requireCapability, requireStaffRole, type Scope, type StaffRole } from '../../platform/authorization.js';
import { withUnitOfWork, type UnitOfWork } from '../../platform/unit-of-work.js';
import { planningTeam } from './planning-team.js';
import { advanceInvoiceEvidence, milestoneRevision } from '../practice/public.js';
import { acceptedInvoiceContract, draftBalanceOnRelease, engagementLetterTermsState, finalFeeNote, hasClientAcceptanceEvidence, openClientPortal } from '../commercial/public.js';
import {
  auditFinalReleaseEvidence,
  reportEvidenceBlockers,
  auditManagerReviewEvidence,
  confirmationOpinionBlocker,
  auditReportAuthorizationEvidence,
  auditWorkprogramSubmissionEvidence, prepareWorkprogramSubmission, submitAuditWorkprogram,
  eqrSigningEvidence,
  freezeReviewedArchivesForEngagement,
} from '../reporting/public.js';
import { scheduleDeadline, type ScheduledDeadlineContext } from '../../platform/scheduler.js';
import { archiveDeadline, COMPLIANCE_ARCHIVE_LOCK_EVENT, consistentArchiveSchedule } from './compliance-archive-deadline.js';

export { COMPLIANCE_ARCHIVE_LOCK_DAYS, COMPLIANCE_ARCHIVE_LOCK_EVENT } from './compliance-archive-deadline.js';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Guarded engagement lifecycle commands.
 *
 * The eleven primary state names are preserved, but state never advances by walking an array.
 * A caller names a command; the server derives the only permitted target state from the current
 * state, checks the command's evidence predicate, and writes the state change, the append-only
 * history row, the audit event and the idempotency receipt in one transaction.
 */
export type LifecycleCommand = typeof lifecycleCommands[number];

export type TransitionDefinition = {
  from: readonly string[];
  to: string;
  requiresReason: boolean;
  evidence: 'NONE' | 'FINALIZED_TRIAL_BALANCE' | 'FINALIZED_TRIAL_BALANCE_AND_APPROVED_MATERIALITY' | 'PROPOSAL_DRAFTED' | 'PROPOSAL_PRESENTED' | 'DUAL_KEY_CLEARED' | 'ADVANCE_SETTLED' | 'MANAGER_REVIEW_COMPLETE' | 'PARTNER_REPORT_APPROVED' | 'FINAL_PACKAGE_READY' | 'ARCHIVE_EARLY_LOCK';
  description: string;
  terminalOutcome?: typeof lifecycleTerminalOutcomes[number];
};

export const transitions: Readonly<Record<LifecycleCommand, TransitionDefinition>> = Object.freeze({
  OPEN_PROPOSAL: {
    from: ['LEAD_INGESTION'],
    to: 'PROPOSAL_GENERATION',
    requiresReason: false,
    evidence: 'PROPOSAL_DRAFTED',
    description: 'Open commercial work once a draft proposal exists for the client.',
  },
  DISPATCH_PROPOSAL: {
    from: ['PROPOSAL_GENERATION'],
    to: 'DUAL_KEY_PENDING',
    requiresReason: false,
    evidence: 'PROPOSAL_PRESENTED',
    description: 'Dispatch the proposal; the engagement then waits for both acceptance keys.',
  },
  REJECT_PROSPECT: {
    from: ['DUAL_KEY_PENDING'],
    to: 'DUAL_KEY_PENDING',
    requiresReason: true,
    evidence: 'NONE',
    description: 'Record a reasoned terminal rejection while preserving the prospect and its history.',
    terminalOutcome: 'PROSPECT_REJECTED',
  },
  ISSUE_ENGAGEMENT_LETTER: {
    from: ['DUAL_KEY_PENDING'],
    to: 'ADVANCE_BILLING',
    requiresReason: false,
    evidence: 'DUAL_KEY_CLEARED',
    description: 'Issue the ISA 210 letter after Key 1 (client acceptance) and Key 2 (Partner risk clearance).',
  },
  ACTIVATE_PORTAL: {
    from: ['ADVANCE_BILLING'],
    to: 'PORTAL_ACTIVE_PLANNING',
    requiresReason: false,
    evidence: 'ADVANCE_SETTLED',
    description: 'Activate planning after the 50% advance is invoiced, paid and receipted.',
  },
  START_FIELDWORK: {
    from: ['PORTAL_ACTIVE_PLANNING'],
    to: 'FIELDWORK_EXECUTION',
    requiresReason: false,
    evidence: 'FINALIZED_TRIAL_BALANCE_AND_APPROVED_MATERIALITY',
    description: 'Begin assigned testing once an accepted trial balance and a current approved plan exist.',
  },
  SUBMIT_FOR_REVIEW: {
    from: ['FIELDWORK_EXECUTION'],
    to: 'MANAGERIAL_REVIEW',
    requiresReason: false,
    evidence: 'FINALIZED_TRIAL_BALANCE',
    description: 'Submit the engagement for managerial review.',
  },
  REAPPROVE_PLAN: {
    from: ['FIELDWORK_EXECUTION'],
    to: 'FIELDWORK_EXECUTION',
    requiresReason: true,
    evidence: 'FINALIZED_TRIAL_BALANCE_AND_APPROVED_MATERIALITY',
    description: 'Approve reviewed changes to the plan without advancing fieldwork.',
  },
  RETURN_FOR_REWORK: {
    from: ['MANAGERIAL_REVIEW', 'PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'],
    to: 'FIELDWORK_EXECUTION',
    requiresReason: true,
    evidence: 'NONE',
    description: 'Return work under managerial or Partner review, or an authorized report that was not delivered, to fieldwork with a recorded reason.',
  },
  APPROVE_MANAGER_REVIEW: {
    from: ['MANAGERIAL_REVIEW'],
    to: 'PARTNER_APPROVAL',
    requiresReason: false,
    evidence: 'MANAGER_REVIEW_COMPLETE',
    description: 'Release completed managerial review to Partner approval only after its work and review gates clear.',
  },
  AUTHORIZE_FINAL_REPORT: {
    from: ['PARTNER_APPROVAL'],
    to: 'DELIVERABLE_RELEASE',
    requiresReason: false,
    evidence: 'PARTNER_REPORT_APPROVED',
    description: 'Authorize the report only after Partner review, opinion selection and version-bound image approval.',
  },
  RELEASE_FINAL_PACKAGE: {
    from: ['DELIVERABLE_RELEASE'],
    to: 'COMPLIANCE_COUNTDOWN',
    requiresReason: false,
    evidence: 'FINAL_PACKAGE_READY',
    description: 'Release the complete final package after the LOR, final invoice and client upload freeze are recorded.',
  },
  LOCK_ARCHIVE: {
    from: ['COMPLIANCE_COUNTDOWN'],
    to: 'ARCHIVED_READ_ONLY',
    requiresReason: true,
    evidence: 'ARCHIVE_EARLY_LOCK',
    description: 'Apply a reasoned Partner early lock; the scheduled 60-day lock is implemented with the archive deadline task.',
  },
});

/** Engagement state alone never grants authority: command roles are checked inside the transaction. */
const commandRoles: Readonly<Record<LifecycleCommand, readonly StaffRole[]>> = Object.freeze({
  OPEN_PROPOSAL: ['APPROVER'],
  DISPATCH_PROPOSAL: ['APPROVER'],
  REJECT_PROSPECT: ['APPROVER'],
  ISSUE_ENGAGEMENT_LETTER: ['APPROVER'],
  ACTIVATE_PORTAL: ['BILLING', 'APPROVER'],
  START_FIELDWORK: ['APPROVER'],
  REAPPROVE_PLAN: ['APPROVER'],
  SUBMIT_FOR_REVIEW: ['PREPARER', 'REVIEWER', 'APPROVER'],
  RETURN_FOR_REWORK: ['REVIEWER', 'APPROVER'],
  APPROVE_MANAGER_REVIEW: ['REVIEWER', 'APPROVER'],
  AUTHORIZE_FINAL_REPORT: ['APPROVER'],
  RELEASE_FINAL_PACKAGE: ['APPROVER'],
  LOCK_ARCHIVE: ['APPROVER'],
});

export function permittedCommands(currentState: string, terminalOutcome: typeof lifecycleTerminalOutcomes[number] | null = null): LifecycleCommand[] {
  if (terminalOutcome) return [];
  return lifecycleCommands.filter((command) => transitions[command].from.includes(currentState));
}

/** Exported for boundary tests: a command whose source state does not currently apply is rejected. */
export function canApply(command: string, currentState: string, terminalOutcome: typeof lifecycleTerminalOutcomes[number] | null = null): boolean {
  const definition = transitions[command as LifecycleCommand];
  return !terminalOutcome && Boolean(definition) && definition.from.includes(currentState);
}

type LifecycleGateCode = typeof import('@auditsphere/contracts').lifecycleGateCodes[number];
type LifecycleGateReason = { code: LifecycleGateCode; message: string };
type InitialPlanReview = {
  workprogram: PlanWorkprogram;
  periodStart: string; periodEnd: string; publication: number | null; periodMappingVersion: number | null; reviewedProcedures: number;
  team: { name: string; role: string }[]; fieldworkStart: string; draftReport: string; finalReport: string; filingCutoff: string;
  balanceCurrency: string;
  reportingProfile: PlanReportingProfile;
  accountingBasis: string | null;
  mandate: 'ACCEPTED_LETTER' | 'RECEIPTED_PROPOSAL';
  signedPdfVerifiedAt: string | null; receiptedProposalRevision: number | null;
};
type ApprovedScope = { currency: string | null; serviceProfileId: string | null; periodStart: string | null; periodEnd: string | null };
type LifecycleEvidence = {
  archiveSchedule?: { signatureApprovalId: string; reportDate?: string; reportSignedAt: string; archiveDueAt: string };
  submissionReview?: { expectedPlanDigest: string; submissionVersion: number; submittedProcedures: number;
    pendingProgram?: { programCode: string; programVersion: number } };
  reportingProfile?: PlanReportingProfile; previousReportingProfile?: PlanReportingProfile; reportingBlocker?: ReportingBlocker;
  proposalReference?: { proposalId: string; documentId: string; letterSha256: string; acceptanceId: string; dispatchId: string; offer: { revision: string; sha256: string } };
  balanceCurrency?: string; accountingBasis?: string | null; previousAccountingBasis?: string | null; previousScope?: ApprovedScope; initialReview?: InitialPlanReview; values: Record<string, unknown>; unmet: LifecycleGateReason[]; planDigest?: string; changedPlanSections?: string[] };

function planningSections(snapshot: Record<string, unknown>) {
  const program = snapshot['workprogram'] as Record<string, unknown> | undefined;
  return {
    scope: planningScope(snapshot),
    ...(snapshot['reportingProfile'] ? { reporting: snapshot['reportingProfile'] } : {}),
    terms: [snapshot['acceptedLetter'] ?? null, snapshot['activation'] ?? null, snapshot['receiptedProposal'] ?? null],
    source: snapshot['source'], materiality: snapshot['materiality'], staffing: snapshot['staffing'],
    milestones: snapshot['milestones'], risks: [snapshot['riskRouting'], snapshot['qualitativeRiskDigest'] ?? null],
    // Ordinary submissions and reviews change the execution digest only.
    procedures: [program?.['id'] ?? null, snapshot['procedurePlanDigest'] ?? null],
  };
}
type LifecycleClient = typeof db | Prisma.TransactionClient;

export async function terminalOutcome(client: LifecycleClient, engagementId: string) {
  const rejection = await client.engagementTransition.findFirst({ where: { engagementId, command: 'REJECT_PROSPECT' }, select: { id: true } });
  return rejection ? 'PROSPECT_REJECTED' as const : null;
}

// An issued letter uses the commercial evidence that admitted the engagement
// to planning. A current payment alone cannot replace that recorded mandate.
async function matchesPortalMandate(client: LifecycleClient, engagementId: string, values: Record<string, unknown>) {
  const transition = await client.engagementTransition.findFirst({ where: { engagementId,
    command: 'ACTIVATE_PORTAL', fromState: 'ADVANCE_BILLING', toState: 'PORTAL_ACTIVE_PLANNING' },
    orderBy: { version: 'desc' }, select: { evidence: true } });
  const evidence = transition?.evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  return ['key1ProposalId', 'key2ClearanceId', 'advanceProposalId', 'advanceInvoiceId', 'advanceReceiptId']
    .every(key => typeof values[key] === 'string' && values[key] === evidence[key]);
}

// A newer activation is authoritative even if it is ineligible. Never fall
// back to an older letter to bypass its acceptance decision.
export async function reportingBasis(client: LifecycleClient, scope: Scope) {
  const engagement = await client.engagement.findFirst({ where: { id: scope.engagementId, firmId: scope.firmId,
    clientId: scope.clientId, serviceRoute: 'FinancialStatementAudit' },
    select: { id: true, firmId: true, clientId: true, serviceRoute: true, currency: true, periodStart: true, periodEnd: true } });
  if (!engagement?.periodStart || !engagement.periodEnd || !/^[A-Z]{3}$/.test(engagement.currency)) return null;
  const activation = await client.engagementActivation.findFirst({ where: scope, select: { id: true,
    decision: { select: { serviceRoute: true, decision: true, engagementId: true } } } });
  if (activation) {
    const { decision } = activation;
    if (decision.serviceRoute !== 'FinancialStatementAudit' || !['Accepted', 'AcceptedWithConditions'].includes(decision.decision)
      || (decision.engagementId !== null && decision.engagementId !== engagement.id)) return null;
    return { engagement, source: { activationId: activation.id, issuedLetterId: null } };
  }
  const issued = await client.engagementLetterRecord.findFirst({ where: { ...scope, proposal: { ...scope,
    periodStart: engagement.periodStart, periodEnd: engagement.periodEnd, currency: engagement.currency } },
    select: { id: true, proposalId: true } });
  if (!issued) return null;
  const { values, unmet } = await evaluateEvidence(client, engagement, 'ACTIVATE_PORTAL');
  if (unmet.length || values.key1ProposalId !== issued.proposalId ||
      !await matchesPortalMandate(client, engagement.id, values)) return null;
  return { engagement, source: { activationId: null, issuedLetterId: issued.id } };
}

/** Reuse the locked Partner comparison, including the worker result, mapping,
 * commercial terms and procedure plan. A missing decision is never current. */
export async function approvedPeriodWorkprogramBasis(tx: Prisma.TransactionClient,
  engagement: Parameters<typeof evaluateEvidence>[1], actorId: string) {
  const { values, unmet, changedPlanSections } = await evaluateEvidence(tx, engagement, 'REAPPROVE_PLAN', actorId, true);
  if (changedPlanSections?.length !== 0 || unmet.length !== 1 || unmet[0]?.code !== 'PLANNING_UNCHANGED' ||
      typeof values.previousApprovalId !== 'string' || typeof values.acceptedPeriodDatasetId !== 'string' ||
      typeof values.materialityPeriodMappingId !== 'string' || typeof values.approvedMaterialityAssessmentId !== 'string') return null;
  return { id: values.approvedMaterialityAssessmentId };
}

type PlanningEngagement = { id: string; state?: string; firmId: string; clientId: string; serviceRoute: string | null; serviceProfileId?: string | null; currency?: string; periodStart?: Date | null; periodEnd?: Date | null };

async function compareApprovedPlan(client: LifecycleClient, engagement: PlanningEngagement, actorId?: string, locked = false) {
  const previous = await client.engagementTransition.findFirst({
    where: { engagementId: engagement.id, command: { in: ['START_FIELDWORK', 'REAPPROVE_PLAN'] }, toState: 'FIELDWORK_EXECUTION' },
    orderBy: { version: 'desc' }, select: { id: true, evidence: true, createdAt: true },
  });
  const evidence = previous?.evidence;
  const prior = evidence && typeof evidence === 'object' && !Array.isArray(evidence) ? evidence['planningApproval'] : null;
  if (!previous || !prior || typeof prior !== 'object' || Array.isArray(prior)) return null;
  const candidate = await evaluateEvidence(client, engagement, 'START_FIELDWORK', actorId, locked);
  if (candidate.unmet.length) return { previous, prior, candidate, comparison: null };
  const plan = candidate.values['planningApproval'] as Record<string, unknown>;
  const current = planningSections(plan);
  const previousSource = priorSourceForComparison(prior['source'], plan['source']);
  const original = planningSections({ ...prior, source: previousSource,
    acceptedLetter: priorLetterForComparison(prior['acceptedLetter'], plan['acceptedLetter'], previous.createdAt),
  });
  const comparable = { ...current, scope: planningScope(plan, prior) };
  const changedPlanSections = (Object.keys(current) as (keyof typeof current)[]).filter(key =>
    normalizedRequestHash(comparable[key]) !== normalizedRequestHash(original[key] ?? null));
  return { previous, prior, candidate, comparison: { plan, current, previousSource, changedPlanSections } };
}

// Only section names are safe to share in gate messages. Keep evidence values in the plan review.
const impactSections: Record<keyof ReturnType<typeof planningSections>, string> = {
  scope: 'engagement scope, currency or reporting period',
  reporting: 'audit reporting profile',
  terms: 'accepted engagement terms',
  source: 'trial balance or mapping',
  materiality: 'materiality assessment',
  staffing: 'team assignments',
  milestones: 'milestone schedule',
  risks: 'risk assessments, ownership or clearance',
  procedures: 'procedure definitions, applicability or risk links',
};

// A versioned plan must still match at signing and delivery. Earlier engagements
// without a versioned approval retain their existing completion checks.
export async function completionPlan(client: LifecycleClient, engagement: PlanningEngagement, actorId?: string, locked = false) {
  const approval = await compareApprovedPlan(client, engagement, actorId, locked);
  if (!approval) return null;
  if (!approval.comparison || approval.comparison.changedPlanSections.length) {
    const reason = approval.comparison
      ? 'Review changes to ' + approval.comparison.changedPlanSections.map(key => impactSections[key]).join(', ') + '.'
      : 'The current evidence could not be verified against the approved plan.';
    return { blocked: true as const, message: 'Partner impact review is required. ' + reason +
      (engagement.state === 'PARTNER_APPROVAL' ? ' Return the engagement to fieldwork from the audit plan to renew it.'
        : engagement.state === 'DELIVERABLE_RELEASE' && await reportWithdrawable(client as Prisma.TransactionClient, { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id })
          ? ' The report was not delivered yet. Withdraw it from the audit plan to renew the plan.' : '') };
  }
  return { blocked: false as const, id: approval.previous.id };
}

export async function requireCurrentCompletionPlan(tx: Prisma.TransactionClient, engagement: PlanningEngagement, actorId: string) {
  const plan = await completionPlan(tx, engagement, actorId, true);
  if (plan?.blocked) throw new ConflictException('PLANNING_IMPACT_REVIEW_REQUIRED: ' + plan.message);
}

/** All transition predicates run against the locked transaction for commands and the same data for gate previews. */
export async function evaluateEvidence(client: LifecycleClient, engagement: PlanningEngagement, command: LifecycleCommand, actorId?: string, locked = false, prepareSubmission = false): Promise<LifecycleEvidence> {
  let balanceCurrency: string | undefined;
  let initialReview: InitialPlanReview | undefined;
  let proposalReference: LifecycleEvidence['proposalReference'];
  const values: Record<string, unknown> = {};
  let archiveSchedule: LifecycleEvidence['archiveSchedule'];
  const unmet: LifecycleGateReason[] = [];
  const fail = (code: LifecycleGateCode, message: string) => unmet.push({ code, message });
  const requireNativeBankCompletionEvidence = async () => {
    const evidence = await nativeBankCompletionEvidence(client, {
      firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
    });
    if (evidence.state === 'NATIVE_RECONCILIATIONS') {
      if (evidence.pending) fail('NATIVE_BANK_RECONCILIATION_REVIEW_REQUIRED', 'Independently approve each current native bank reconciliation before managerial approval');
      // Stale history remains visible to internal evidence reads. Without an approved
      // predecessor/successor policy it cannot satisfy this proof or permanently block a new review.
      if (!evidence.pending && !evidence.stale) values.nativeBankReconciliationReviews = evidence.reviews;
    }
  };
  const requireNativeGoingConcernEvidence = async () => {
    const evidence = await nativeGoingConcernCompletionEvidence(client, {
      firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
    });
    if (evidence.state === 'AMBIGUOUS_NATIVE_ASSESSMENTS') {
      fail('GOING_CONCERN_AMBIGUOUS', 'More than one native going-concern assessment exists; no governing assessment can be inferred');
    } else if (evidence.state === 'ONE_NATIVE_ASSESSMENT') {
      if (!evidence.review) fail('GOING_CONCERN_REVIEW_REQUIRED', 'An independent review of the exact current going-concern evidence is required');
      if (evidence.horizon !== 'MET') fail('GOING_CONCERN_HORIZON_INSUFFICIENT', 'Going-concern evidence must cover at least 12 months after the reporting period ends');
      if (evidence.review && evidence.horizon === 'MET') values.nativeGoingConcernReview = evidence.review;
    }
  };
  const requireCurrentNativeDifferenceReview = async () => {
    const evidence = await nativeDifferenceCompletionEvidence(client, {
      firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
    }, locked);
    if (evidence.state === 'CURRENT_REVIEW_REQUIRED') {
      fail('AUDIT_DIFFERENCES_REVIEW_REQUIRED', 'Independently review the aggregate of all current native audit differences before completing the audit');
    } else if (evidence.state === 'CURRENT_REVIEW') {
      values.nativeDifferenceAggregate = evidence.review;
    }
  };
  const requireCurrentCompletionMateriality = async () => {
    const plan = await planningBasis(client, engagement.id);
    if (!plan.assessment || !plan.independent) {
      fail('APPROVED_MATERIALITY_MISSING', 'Current independently approved materiality is required before completing the audit');
    } else if (!plan.current) {
      fail('MATERIALITY_STALE', 'The approved materiality basis is stale; recalculate and approve it against the current balance or accounting period');
    } else {
      values.approvedMaterialityAssessmentId = plan.assessment.id;
      if (plan.publication) values.materialityPublicationId = plan.publication.id;
      if (plan.periodSource) values.materialityPeriodMappingId = plan.assessment.periodMappingId;
    }
  };

  // These gates use financial-statement audit planning and reporting evidence.
  // Other services need their own approved completion criteria.
  if (['START_FIELDWORK', 'REAPPROVE_PLAN', 'SUBMIT_FOR_REVIEW', 'APPROVE_MANAGER_REVIEW', 'AUTHORIZE_FINAL_REPORT', 'RELEASE_FINAL_PACKAGE'].includes(command) &&
      engagement.serviceRoute !== 'FinancialStatementAudit') {
    fail('AUDIT_SERVICE_ROUTE_REQUIRED', 'This command requires the financial-statement audit route; use the approved service-specific workflow');
    return { values, unmet };
  }

  // Rework and rejection remain available to resolve a blocked engagement.
  // Every forward transition must respect the current scoped hold and client status.
  if (command !== 'RETURN_FOR_REWORK' && command !== 'REJECT_PROSPECT') {
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const [holds, clientRecord] = await Promise.all([
      client.engagementHold.count({ where: { ...scope, releasedAt: null } }),
      client.client.findFirst({ where: { firmId: scope.firmId, id: scope.clientId }, select: { status: true } }),
    ]);
    if (holds) fail('ENGAGEMENT_HELD', 'Resolve the active engagement hold before advancing');
    if (!clientRecord || clientRecord.status === 'ARCHIVED') fail('CLIENT_ARCHIVED', 'An active client record is required before advancing');
  }

  if (command === 'OPEN_PROPOSAL') {
    const proposals = await client.commercialProposal.count({ where: { engagementId: engagement.id } });
    if (!proposals) fail('PROPOSAL_NOT_DRAFTED', 'Draft a commercial proposal before opening commercial work');
    else values.proposals = proposals;
  }
  if (command === 'DISPATCH_PROPOSAL') {
    const presented = await client.commercialProposal.count({ where: { engagementId: engagement.id, status: { in: ['PRESENTED', 'ACCEPTED'] }, presentedSnapshot: { not: Prisma.DbNull } } });
    if (!presented) fail('PROPOSAL_NOT_PRESENTED', 'Present a proposal revision before dispatching it to the client');
    else values.presentedProposals = presented;
  }
  if (command === 'ACTIVATE_PORTAL') {
    const invoice = await advanceInvoiceEvidence(client, engagement.id);
    if (!invoice) fail('ADVANCE_INVOICE_MISSING', 'Issue the 50% advance invoice before activating the portal');
    else {
      if (!invoice.settled || Decimal6.from(invoice.paidToDate).compare(Decimal6.from(invoice.amount)) !== 0) fail('ADVANCE_PAYMENT_MISSING', 'Record the full 50% advance payment before activating the portal');
      else values.advanceInvoiceId = invoice.invoiceId;
      if (!invoice.receiptId) fail('ADVANCE_RECEIPT_MISSING', 'Issue the official advance receipt before activating the portal');
      else values.advanceReceiptId = invoice.receiptId;
      if (!unmet.length) {
        const contract = await acceptedInvoiceContract(client, {
          firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
        });
        if (!contract || contract.proposalId !== invoice.proposalId || contract.proposalRevision !== invoice.proposalRevision ||
            contract.currency !== invoice.currency || Decimal6.from(contract.totalAmount).compare(Decimal6.from(invoice.contractFee)) !== 0)
          fail('CLIENT_ACCEPTANCE_STALE', 'The receipted advance must match the issued letter and the accepted proposal revision');
        else values.advanceProposalId = contract.proposalId;
      }
    }
  }
  // Both approvals must still be valid when the paid engagement enters planning.
  if (command === 'ISSUE_ENGAGEMENT_LETTER' || (command === 'ACTIVATE_PORTAL' && unmet.length === 0)) {
    const key1 = await client.commercialProposal.findFirst({ where: { engagementId: engagement.id, status: 'ACCEPTED', clientResponse: { not: Prisma.DbNull } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    if (!key1) fail('CLIENT_ACCEPTANCE_MISSING', 'Key 1 is missing: the client must accept the exact presented proposal revision with evidence');
    else if (command === 'ACTIVATE_PORTAL' && values.advanceProposalId !== key1.id)
      fail('CLIENT_ACCEPTANCE_STALE', 'The advance does not cover the current proposal');
    else values.key1ProposalId = key1.id;
    const key2 = await client.riskClearance.findFirst({ where: { engagementId: engagement.id }, orderBy: { clearedAt: 'desc' } });
    if (!key2) fail('PARTNER_RISK_CLEARANCE_MISSING', 'Key 2 is missing: Partner risk clearance (ISA 220) must be recorded');
    else {
      // T059: the clearance must cite a cleared acceptance case at the case's CURRENT review
      // version — a stale approval from before post-clearance edits can never satisfy the gate.
      if (!key2.acceptanceCaseId) fail('PARTNER_RISK_CLEARANCE_STALE', 'Key 2 is stale: the clearance must be recorded through a completed acceptance review');
      else {
        const cited = await client.acceptanceCase.findUnique({ where: { id: key2.acceptanceCaseId } });
        if (!cited || cited.status !== 'CLEARED' || !key2.reviewVersion || cited.reviewVersion !== key2.reviewVersion) {
          fail('PARTNER_RISK_CLEARANCE_STALE', 'Key 2 is stale: the cited acceptance review changed after clearance; re-clear the current review version');
        } else if (!cited.completedBy || !cited.completedAt || cited.clearedBy !== key2.clearedBy || cited.completedBy === key2.clearedBy) {
          // F01: Key 2 needs a recorded completer at the cleared version and an independent clearer.
          fail('PARTNER_RISK_CLEARANCE_STALE', 'Key 2 is not independent: the cited review needs a recorded completer and a different clearing Partner');
        }
        values.key2ClearanceId = key2.id;
      }
    }
    // A race or drift that desynchronises the acceptance evidence cannot produce a false
    // clearance: the accepted response must cite the exact presented revision.
    if (key1) {
      const snapshot = key1.presentedSnapshot as { revision?: number } | null;
      const response = key1.clientResponse as { revision?: number } | null;
      if (!snapshot || !response || snapshot.revision !== key1.revision || response.revision !== key1.revision || !await hasClientAcceptanceEvidence(client, key1)) {
        fail('CLIENT_ACCEPTANCE_STALE', 'The accepted proposal evidence does not match its presented revision; re-present and re-accept before issuing the letter');
      }
    }
  }
  const requireSubmission = async () => {
    const wpEv = await auditWorkprogramSubmissionEvidence(
      client,
      { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
      typeof values.approvedMaterialityAssessmentId === 'string' ? values.approvedMaterialityAssessmentId : undefined,
    );
    if (!wpEv.submission) {
      fail('WORKPROGRAM_SUBMISSIONS_MISSING', 'Every assigned workprogram procedure must be submitted before manager review can begin');
    } else {
      values.workprogramSubmissionId = wpEv.submission.id;
      return wpEv.submission;
    }
  };
  const currentTerms = () => engagementLetterTermsState(client, {
    id: engagement.id, firmId: engagement.firmId, clientId: engagement.clientId, serviceRoute: engagement.serviceRoute,
    periodStart: engagement.periodStart ?? null, periodEnd: engagement.periodEnd ?? null,
  });
  // Recheck the same Partner-approved inputs even after a successful submission.
  let comparedManagerPlan = false;
  if (command === 'REAPPROVE_PLAN' || command === 'SUBMIT_FOR_REVIEW' || command === 'APPROVE_MANAGER_REVIEW') {
    const approval = await compareApprovedPlan(client, engagement, actorId, locked);
    if (approval) {
      if (!approval.comparison) return command === 'APPROVE_MANAGER_REVIEW'
        ? { values, unmet: approval.candidate.unmet } : approval.candidate;
      const { previous, prior, candidate, comparison: { plan, current, previousSource, changedPlanSections } } = approval;
      if (command === 'REAPPROVE_PLAN') {
        if (!changedPlanSections.length) fail('PLANNING_UNCHANGED', 'The plan is already approved for these inputs');
        return { values: { ...candidate.values, previousApprovalId: previous.id, changedPlanSections }, unmet, initialReview: candidate.initialReview,
          proposalReference: candidate.proposalReference, reportingProfile: candidate.reportingProfile,
          previousReportingProfile: changedPlanSections.includes('reporting')
            ? previousReportingProfile.parse(prior['reportingProfile']) ?? null : null,
          balanceCurrency: candidate.balanceCurrency, accountingBasis: accountingBasis(plan['source']), previousAccountingBasis: accountingBasis(previousSource),
          previousScope: {
            currency: typeof prior['currency'] === 'string' ? prior['currency'] : null,
            serviceProfileId: typeof prior['serviceProfileId'] === 'string' ? prior['serviceProfileId'] : null,
            periodStart: typeof prior['periodStart'] === 'string' ? prior['periodStart'] : null,
            periodEnd: typeof prior['periodEnd'] === 'string' ? prior['periodEnd'] : null,
          },
          planDigest: normalizedRequestHash([previous.id, current]), changedPlanSections };
      }
      if (changedPlanSections.length) fail('PLANNING_IMPACT_REVIEW_REQUIRED',
        (command === 'APPROVE_MANAGER_REVIEW' ? 'Return to fieldwork for Partner review of changes to ' :
          'Partner impact review is required for changes to ') + changedPlanSections.join(', '));
      else values.planningApprovalId = previous.id;
      if (command === 'SUBMIT_FOR_REVIEW') {
        // Reuse the exact basis just compared, including the staffing and risk checks.
        for (const key of ['finalizedImports', 'acceptedPeriodDatasetId', 'materialityPeriodMappingId', 'approvedMaterialityAssessmentId', 'riskRouting', 'riskClearanceIds']) {
          if (candidate.values[key] !== undefined) values[key] = candidate.values[key];
        }
        const submission = await requireSubmission();
        // Keep the missing-submission gate intact until the staff command records
        // the reviewed program in the same transaction as the transition.
        if (prepareSubmission && actorId && !submission && unmet.length === 1 && unmet[0]?.code === 'WORKPROGRAM_SUBMISSIONS_MISSING') {
          const preview = await prepareWorkprogramSubmission(client, {
            firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
          });
          if (preview) {
            const { submissionVersion, submittedProcedures, ...pendingProgram } = preview;
            const expectedPlanDigest = normalizedRequestHash({ actorId, approvalId: previous.id, plan, preview });
            return { values, unmet, submissionReview: { expectedPlanDigest, submissionVersion, submittedProcedures, pendingProgram } };
          }
        }
        if (!submission || unmet.length || !actorId) return { values, unmet };
        // Only a current versioned plan and a complete submission can be confirmed
        // through the staff workspace. Bind execution changes as well as plan changes.
        const expectedPlanDigest = normalizedRequestHash({ actorId, approvalId: previous.id,
          plan, submissionId: submission.id, submissionVersion: submission.version });
        return { values, unmet, submissionReview: { expectedPlanDigest, submissionVersion: submission.version,
          submittedProcedures: submission.submittedProcedureCount } };
      }
      comparedManagerPlan = true;
      values.riskClearanceIds = candidate.values.riskClearanceIds;
      if (candidate.values.riskRouting) values.riskRouting = candidate.values.riskRouting;
    } else if (command === 'REAPPROVE_PLAN') {
      fail('PLANNING_APPROVAL_MISSING', 'A recorded versioned fieldwork start is required before approving changes');
      return { values, unmet };
    }
  }
  const planScope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  let reportingProfile: PlanReportingProfile = null;
  let reportingBlocker: ReportingBlocker | undefined;
  if (command === 'START_FIELDWORK' || (command === 'APPROVE_MANAGER_REVIEW' && !comparedManagerPlan)) {
    const profile = await planReportingProfile(client, planScope, engagement, () => reportingBasis(client, planScope));
    if (profile?.reason) {
      fail('PLANNING_APPROVAL_MISSING', profile.reason === 'SCOPE_MISMATCH'
        ? 'Record an audit reporting profile matching the current activation, period and currency.'
        : 'Record independent method-owner approval for the latest audit reporting profile.');
      reportingBlocker = profile;
    } else reportingProfile = profile;
  }
  const requireResponses = (evidence: Awaited<ReturnType<typeof lifecycleRiskEvidence>>) => {
    if (evidence.missingReviewerIds.length) fail('RISK_OWNERS_MISSING',
      'Each significant risk needs a current engagement Partner with review authority independent of its assessor and execution owner.');
    if (evidence.incompleteResponseIds.length) fail('WORKPROGRAM_PLANNING_INCOMPLETE',
      'Each significant risk needs an assertion, a planned response and a link to an applicable procedure.');
  };
  const requireRiskRouting = async (stage: string, basis?: Awaited<ReturnType<typeof planningBasis>>,
    roster?: Awaited<ReturnType<typeof planningTeam>>) => {
    const riskEvidence = await lifecycleRiskEvidence(client, planScope, basis, roster);
    if (riskEvidence.blockedRiskIds.length) fail('RED_RISK_CLEARANCE_MISSING',
      'Current risk assessments and independently authorized Red risk clearances are required before ' + stage);
    if (riskEvidence.unownedRiskIds.length) fail('RISK_OWNERS_MISSING',
      'Every Amber and Red risk needs a currently staffed owner at the required grade');
    requireResponses(riskEvidence);
    if (!riskEvidence.blockedRiskIds.length && !riskEvidence.unownedRiskIds.length && !riskEvidence.incompleteResponseIds.length && !riskEvidence.missingReviewerIds.length) {
      values.riskClearanceIds = riskEvidence.clearanceIds;
      if (riskEvidence.routing.length) values.riskRouting = riskEvidence.routing;
    }
    return riskEvidence.routing;
  };
  if (command === 'START_FIELDWORK' || command === 'SUBMIT_FOR_REVIEW') {
    const finalized = await client.tbImport.count({ where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, status: 'FINALIZED' } });
    const plan = await planningBasis(client, engagement.id);
    // A period approval alone is insufficient. Require a current, independently
    // accepted worker result and the same accounting proof as manual audit work.
    const period = command === 'START_FIELDWORK' && !finalized && plan.ready && plan.periodSource &&
      engagement.periodStart && engagement.periodEnd && engagement.currency &&
      await acceptedPeriodBalance(client, planScope, engagement.periodStart, engagement.periodEnd, {
        datasetId: plan.periodSource.context.datasetId,
        ...(plan.assessment?.explicitContext ? { periodId: plan.periodSource.context.periodId } : {}),
      })
      ? await supplementalPlanning(client, { scope: planScope, currency: engagement.currency,
        periodStart: engagement.periodStart.toISOString().slice(0, 10), periodEnd: engagement.periodEnd.toISOString().slice(0, 10) }, plan)
      : null;
    if (finalized) values.finalizedImports = finalized;
    else if (!period) fail('FINALIZED_TRIAL_BALANCE_MISSING', 'A finalized trial balance or a verified reporting-period balance is required');
    if (command === 'START_FIELDWORK') {
      const { assessment: approved, publication: latestPublication, independent, current } = plan;
      const basis = period ? plan.periodSource?.context.basis ?? null : null;
      const source = period ? {
        basis,
        periodId: period.periodId, bookId: period.bookId, datasetId: period.datasetId, datasetRevision: period.datasetRevision,
        sourceDecisionId: period.sourceDecisionId, sourceDecisionGeneration: period.sourceDecisionGeneration,
        mappingId: period.mappingId, mappingVersion: period.mappingVersion, taxonomyVersionId: period.taxonomyId,
        digest: period.datasetDigest, currency: period.currency,
      } : latestPublication && approved ? {
        publicationId: latestPublication.id, sequence: latestPublication.sequence, importId: latestPublication.importId,
        mappingApprovalId: latestPublication.mappingApprovalId, taxonomyVersionId: approved.taxonomyVersionId, digest: latestPublication.digest,
      } : null;
      if (!approved || !independent) fail('APPROVED_MATERIALITY_MISSING', 'An independently approved materiality assessment is required for the latest calculation before fieldwork can start');
      else if (!source || !current) fail('MATERIALITY_STALE', 'The approved materiality assessment is stale; recalculate and approve it before fieldwork can start');
      else {
        values.approvedMaterialityAssessmentId = approved.id;
        if (period) {
          values.acceptedPeriodDatasetId = period.datasetId;
          values.materialityPeriodMappingId = period.mappingId;
        } else if (latestPublication) values.publicationId = latestPublication.id;
      }
      // Revision 2.3: procedures due at planning approval are reviewed before assigned testing starts.
      const readiness = await loadWorkprogramReadiness(client, { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id });
      const planning = evaluateWorkprogramGate(readiness, 'PLANNING_APPROVAL');
      if (!planning.ready) fail('WORKPROGRAM_PLANNING_INCOMPLETE', describeGate('PLANNING_APPROVAL', planning));
      else values.planningProceduresReviewed = planning.satisfiedCount;
      // AC-03: protected commencement needs the engagement's current engagement letter terms accepted.
      // A legacy engagement with no commercial basis at all is left to its legacy planning preconditions.
      const activation = await client.engagementActivation.findFirst({ where: planScope,
        select: { id: true, acceptanceDecisionId: true, acceptancePath: true, reviewBasis: true } });
      const terms = await currentTerms();
      if (period && (!activation || typeof terms !== 'object' || !('feeAgreementId' in terms)))
        fail('CLIENT_ACCEPTANCE_STALE', 'A period-based audit requires activation and the current linked agreement and accepted letter');
      else if (terms === 'not-accepted') fail('CLIENT_ACCEPTANCE_STALE',
        'The current engagement letter terms are not accepted; record the client\'s agreement to the exact current Partner-authorized letter before fieldwork can start');
      else if (terms === 'absent') {
        const commercial = activation !== null
          || await client.engagementFeeAgreement.count({ where: { firmId: engagement.firmId, engagementId: engagement.id } }) > 0;
        if (commercial) fail('CLIENT_ACCEPTANCE_STALE',
          'The engagement has a commercial basis but no current accepted engagement letter terms; record the current terms before fieldwork can start');
      }
      // Earlier engagements use an issued letter, independent clearance and a receipted advance.
      const issued = await client.engagementLetterRecord.findFirst({ where: planScope,
        select: { id: true, proposal: { select: { id: true, revision: true, periodStart: true, periodEnd: true } } } });
      let receiptedProposal = null;
      if (issued && !unmet.length) {
        const mandate = await evaluateEvidence(client, engagement, 'ACTIVATE_PORTAL', actorId, locked);
        const { proposal } = issued;
        if (mandate.unmet.length) unmet.push(...mandate.unmet);
        else if (!await matchesPortalMandate(client, engagement.id, mandate.values))
          fail('CLIENT_ACCEPTANCE_STALE', 'The issued proposal, Partner clearance and receipted advance must match the recorded portal activation.');
        else if (proposal.id !== mandate.values.key1ProposalId ||
            proposal.periodStart.getTime() !== engagement.periodStart?.getTime() ||
            proposal.periodEnd.getTime() !== engagement.periodEnd?.getTime())
          fail('CLIENT_ACCEPTANCE_STALE', 'The issued proposal must cover the current engagement period');
        else receiptedProposal = { letterId: issued.id, proposalId: proposal.id, revision: proposal.revision,
          clearanceId: mandate.values.key2ClearanceId, invoiceId: mandate.values.advanceInvoiceId, receiptId: mandate.values.advanceReceiptId };
      }
      if (plan.ready) {
        const roster = !unmet.length ? await planningTeam(client, planScope) : undefined;
        const routing = await requireRiskRouting('starting fieldwork', plan, roster);
        // Previews expose only the digest. Only a locked transition persists the approval.
        if (roster && !unmet.length && source && approved && readiness.adoption) {
          balanceCurrency = approved.currency;
          const schedule = await milestoneRevision(client, planScope);
          const periodStart = engagement.periodStart?.toISOString().slice(0, 10);
          const periodEnd = engagement.periodEnd?.toISOString().slice(0, 10);
          const partners = roster.team.filter(m => m.level === 'ENGAGEMENT_PARTNER' && m.authorizationRole === 'APPROVER');
          const staffed = partners.length > 0 && roster.team.some(m => m.level === 'AUDIT_MANAGER' && m.authorizationRole === 'REVIEWER') &&
            roster.team.some(m => m.authorizationRole === 'PREPARER');
          const scheduled = schedule && periodStart && periodEnd && periodStart <= periodEnd && schedule.periodEnd === periodEnd;
          if ((issued || activation) && (!staffed || !scheduled)) {
            fail('PLANNING_APPROVAL_MISSING', 'Assign the Partner, audit manager and preparer and save milestones for the current period.');
            return { values, unmet };
          }
          if (scheduled && staffed && readiness.planProgram && (receiptedProposal || (activation && typeof terms === 'object')) &&
              partners.some(m => m.userId === actorId)) {
            initialReview = { workprogram: readiness.planProgram, balanceCurrency, reportingProfile, periodStart, periodEnd, accountingBasis: basis, publication: latestPublication?.sequence ?? null,
              periodMappingVersion: period?.mappingVersion ?? null, reviewedProcedures: planning.satisfiedCount,
              team: roster.team.map(m => ({ name: m.name, role: m.levelLabel })),
              fieldworkStart: schedule.fieldworkStart, draftReport: schedule.draftReport, finalReport: schedule.finalReport,
              signedPdfVerifiedAt: typeof terms === 'object' ? terms.signedPdf?.verifiedAt ?? null : null,
              receiptedProposalRevision: receiptedProposal?.revision ?? null,
              filingCutoff: schedule.filingCutoff, mandate: typeof terms === 'object' ? 'ACCEPTED_LETTER' : 'RECEIPTED_PROPOSAL' };
          }
          if (typeof terms === 'object') {
            const { proposalId, documentId, letterSha256, acceptanceId, dispatchId, offer } = terms;
            proposalReference = { proposalId, documentId, letterSha256, acceptanceId, dispatchId, offer };
          }
          values.planningApproval = {
            schemaVersion: 1, ...planScope, currency: engagement.currency ?? null, serviceRoute: engagement.serviceRoute, serviceProfileId: engagement.serviceProfileId ?? null,
            ...(reportingProfile && { reportingProfile }),
            activation, receiptedProposal, acceptedLetter: typeof terms === 'object' ? terms : null,
            periodStart: engagement.periodStart?.toISOString().slice(0, 10) ?? null,
            periodEnd: engagement.periodEnd?.toISOString().slice(0, 10) ?? null,
            source,
            materiality: { assessmentId: approved.id, inputHash: approved.inputHash, policyVersion: approved.policyVersion },
            workprogram: { ...readiness.adoption, stateDigest: readiness.stateDigest, reviewed: planning.satisfiedCount },
            procedurePlanDigest: await procedurePlanDigest(client, planScope),
            qualitativeRiskDigest: await qualitativeRiskPlanDigest(client, planScope),
            staffing: roster.staffing, milestones: schedule ? { id: schedule.id, revision: schedule.revision } : null, riskRouting: routing,
          };
        }
      }
    } else {
      if (finalized) {
        if (!plan.independent) fail('APPROVED_MATERIALITY_MISSING', 'Current independently approved materiality is required before submitting fieldwork');
        else if (!plan.current) fail('MATERIALITY_STALE', 'The approved planning basis is stale; refresh it before submitting fieldwork');
        else values.approvedMaterialityAssessmentId = plan.assessment?.id;
      }
      await requireSubmission();
    }
    if (command === 'SUBMIT_FOR_REVIEW' && plan.ready) await requireRiskRouting('submitting fieldwork', plan);
  }
  if (command === 'APPROVE_MANAGER_REVIEW') {
    const outstandingNotes = await unresolvedReviewNotes(client, {
      firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id,
    });
    if (outstandingNotes.length) fail('OPEN_REVIEW_NOTES', 'Resolve all review notes independently with authorized evidence before managerial approval');
    else values.openReviewNotes = 0;
    if (!comparedManagerPlan) await requireRiskRouting('managerial review');
    await requireCurrentCompletionMateriality();
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    // An ordinary scoped lifecycle read must not disclose professional review readiness.
    const reviewer = actorId && !locked ? await client.membership.findFirst({
      where: { ...scope, userId: actorId, role: { in: ['REVIEWER', 'APPROVER'] }, user: { active: true } },
      select: { userId: true },
    }) : null;
    if (locked || (reviewer && await hasCapability(client, reviewer.userId, 'LIFECYCLE_COMMAND', scope))) {
      await requireCurrentNativeDifferenceReview();
      await requireNativeGoingConcernEvidence();
      await requireNativeBankCompletionEvidence();
    }
    const completionEv = await auditManagerReviewEvidence(
      client,
      scope,
      typeof values.approvedMaterialityAssessmentId === 'string' ? values.approvedMaterialityAssessmentId : undefined,
    );
    if (!completionEv.workprogramApproval) {
      fail('WORKPROGRAM_SUBMISSIONS_MISSING', 'Assigned workprogram completion and independent Manager approval are required before Partner approval');
    } else {
      values.workprogramApprovalId = completionEv.workprogramApproval.id;
    }
    if (!completionEv.srm) {
      fail('SRM_NOT_COMPILED', 'A current Summary Review Memorandum must be compiled before Partner approval');
    } else {
      values.srmId = completionEv.srm.id;
    }
    if (!completionEv.criticalConfirmationsCleared) {
      fail('CRITICAL_CONFIRMATIONS_PENDING', 'Critical confirmation returns must be cleared before Partner approval');
    } else if (completionEv.clearance) {
      values.partnerClearanceId = completionEv.clearance.id;
      if (completionEv.clearance.opinionEffect) values.confirmationOpinionEffect = completionEv.clearance.opinionEffect;
    }
  }
  const checkCompletionPlan = async () => {
    const plan = await completionPlan(client, engagement, actorId, locked);
    if (plan?.blocked) fail('PLANNING_IMPACT_REVIEW_REQUIRED', plan.message);
    else if (plan) values.planningApprovalId = plan.id;
  };
  if (command === 'AUTHORIZE_FINAL_REPORT') {
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const at = new Date();
    const membership = actorId ? await client.membership.findFirst({
      where: { ...scope, userId: actorId, role: 'APPROVER', user: { active: true, role: 'APPROVER' } },
      select: { userId: true },
    }) : null;
    const partner = actorId && membership ? await partnerAssignmentAt(client, scope, actorId, at) : null;
    if (!actorId || !partner || !await hasCapability(client, actorId, 'LIFECYCLE_COMMAND', scope, at)) {
      fail('REPORT_PARTNER_AUTHORITY_REQUIRED', 'An effective engagement Partner assignment and scoped approval authority are required for report authorization');
      return { values, unmet };
    }
    values.partnerStaffAssignmentId = partner.id;
    await checkCompletionPlan();
    const riskEvidence = await lifecycleRiskEvidence(client, scope);
    requireResponses(riskEvidence);
    if (riskEvidence.blockedRiskIds.length) fail('RED_RISK_CLEARANCE_MISSING',
      'Current risk assessments and independently authorized Red risk clearances are required before report authorization');
    else {
      values.unclearedRedRisks = 0;
      values.riskClearanceIds = riskEvidence.clearanceIds;
    }
    const outstandingNotes = await unresolvedReviewNotes(client, scope);
    if (outstandingNotes.length) fail('OPEN_REVIEW_NOTES', 'Resolve all review notes independently with authorized evidence before report authorization');
    else values.openReviewNotes = 0;
    await requireCurrentCompletionMateriality();
    await requireCurrentNativeDifferenceReview();
    const reportEvidence = await auditReportAuthorizationEvidence(
      client,
      scope,
      typeof values.approvedMaterialityAssessmentId === 'string' ? values.approvedMaterialityAssessmentId : undefined,
    );
    if (!reportEvidence.opinion) {
      fail('REPORT_OPINION_MISSING', 'Select and approve the engagement-type-specific report opinion before authorization');
      fail('PARTNER_IMAGE_APPROVAL_MISSING', 'Record Partner approval bound to the report digest and approved signature-artwork version');
    } else if (!reportEvidence.signatureApproval) {
      values.opinionRecordId = reportEvidence.opinion.id;
      values.reportDigest = reportEvidence.opinion.reportDigest;
      fail('PARTNER_IMAGE_APPROVAL_MISSING', 'Record Partner approval bound to the report digest and approved signature-artwork version');
    } else {
      values.opinionRecordId = reportEvidence.opinion.id;
      values.reportDigest = reportEvidence.opinion.reportDigest;
      values.signatureApprovalId = reportEvidence.signatureApproval.id;
      values.signedReportSha256 = reportEvidence.signatureApproval.signedReportSha256;
      if (reportEvidence.signatureApproval.reportDate) values.reportDate = reportEvidence.signatureApproval.reportDate;
      values.signatureSpecimenId = reportEvidence.signatureApproval.signatureSpecimenId;
      values.firmSealSpecimenId = reportEvidence.signatureApproval.firmSealSpecimenId;
    }
    // D-P90: the statements are approved by management and the representation letter is signed before the report is authorized.
    for (const blocker of await reportEvidenceBlockers(client, scope, reportEvidence.signatureApproval?.reportDate ? new Date(reportEvidence.signatureApproval.reportDate) : null)) fail(blocker.code, blocker.message);
    // Revision 2.3 completion rule: review and completion procedures are reviewed before signing.
    const signing = evaluateWorkprogramGate(await loadWorkprogramReadiness(client, scope), 'REPORT_SIGNING');
    if (!signing.ready) fail('WORKPROGRAM_PRE_SIGNING_REVIEW_INCOMPLETE', describeGate('REPORT_SIGNING', signing));
    else values.preSigningProceduresReviewed = signing.satisfiedCount;
    // Revision 2.3 M2-03 / AC-10: required quality review concurred with the report being authorized.
    const eqr = await eqrSigningEvidence(client, scope, reportEvidence.opinion?.reportDigest ?? null);
    if (eqr.unmet) fail(eqr.unmet.code, eqr.unmet.message);
    else {
      values.eqrApplicabilityId = eqr.applicabilityId;
      values.eqrRequired = eqr.required;
      if (eqr.decisionId) values.eqrDecisionId = eqr.decisionId;
    }
    // R23-D05: a missing Critical reply allows only the modified opinion the Partner recorded for it.
    const confirmations = reportEvidence.opinion && await confirmationOpinionBlocker(client, scope, reportEvidence.opinion.opinionType);
    if (confirmations) fail('CRITICAL_CONFIRMATIONS_PENDING', confirmations);
    // R23-D03: another service to this audit client must not impair independence when the report is authorized.
    const independence = await serviceIndependenceBlockers(client, scope);
    if (independence.length) fail('SERVICE_INDEPENDENCE_UNRESOLVED', independence.map(item => item.message).join(' '));
    // R23-D01: overdue fees of an earlier year are settled or assessed before the next report.
    const overdue = await overdueFeeBlocker(client, scope, engagement.serviceRoute);
    if (overdue) fail('PRIOR_FEES_OVERDUE', overdue);
  }
  if (command === 'RELEASE_FINAL_PACKAGE') {
    await checkCompletionPlan();
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const [releaseEvidence, invoice] = await Promise.all([
      auditFinalReleaseEvidence(client, scope),
      finalFeeNote(client, scope),
    ]);
    if (!releaseEvidence.hasVerifiedRepresentation) {
      fail('SIGNED_LOR_MISSING', 'A current engagement-matched signed LOR must be accepted before final release');
    }
    if (!releaseEvidence.release) {
      fail('FINAL_BUNDLE_MISSING', 'Generate and validate all required final deliverables before release');
    }
    if (!invoice) {
      fail('FINAL_INVOICE_MISSING', 'Finance must post the balance invoice before the final bundle goes to the client');
    } else {
      values.finalInvoice = invoice;
    }
    if (!releaseEvidence.release?.portalUploadsFrozenAt) {
      fail('CLIENT_UPLOAD_FREEZE_MISSING', 'Freeze client portal uploads as part of final package release');
    }
    // By final release every adopted procedure is reviewed or excluded with a reviewed reason.
    const accounted = evaluateWorkprogramGate(await loadWorkprogramReadiness(client, scope), 'FINAL_RELEASE');
    if (!accounted.ready) fail('WORKPROGRAM_NOT_ACCOUNTED', describeGate('FINAL_RELEASE', accounted));
    if (releaseEvidence.hasVerifiedRepresentation && releaseEvidence.release && invoice) {
      const signature = releaseEvidence.release.signatureApproval;
      archiveSchedule = {
        signatureApprovalId: signature.id,
        ...(signature.reportDate && { reportDate: signature.reportDate.toISOString().slice(0, 10) }),
        reportSignedAt: signature.approvedAt.toISOString(),
        archiveDueAt: archiveDeadline(signature).toISOString(),
      };
      values.releaseId = releaseEvidence.release.id;
      values.bundleManifestSha256 = releaseEvidence.release.bundleManifestSha256;
      values.portalUploadsFrozenAt = releaseEvidence.release.portalUploadsFrozenAt.toISOString();
    }
  }
  if (command === 'LOCK_ARCHIVE') {
    const release = await client.engagementTransition.findFirst({
      where: { engagementId: engagement.id, command: 'RELEASE_FINAL_PACKAGE',
        fromState: 'DELIVERABLE_RELEASE', toState: 'COMPLIANCE_COUNTDOWN' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true },
    });
    if (!release) fail('ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED',
      'A recorded final package release is required before the compliance archive can be locked');
    else values.finalReleaseTransitionId = release.id;
    if (!actorId) fail('ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED', 'An authorized engagement Partner must review the archive lock');
    else {
      const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
      const partner = await partnerAssignmentAt(client, scope, actorId, new Date());
      const membership = await client.membership.findFirst({ where: { ...scope, userId: actorId, role: 'APPROVER' }, select: { userId: true } });
      if (!partner || !membership || !await hasCapability(client, actorId, 'LIFECYCLE_COMMAND', scope)) {
        fail('ARCHIVE_DEADLINE_OR_PARTNER_LOCK_REQUIRED', 'An effective engagement Partner assignment and scoped approval authority are required for manual locking');
      } else values.partnerStaffAssignmentId = partner.id;
    }
    values.lockReasonRequired = true;
  }

  if (command === 'START_FIELDWORK' && !unmet.length && values.planningApproval) {
    return { values, unmet, proposalReference, balanceCurrency, reportingProfile, ...(initialReview ? { initialReview } : {}), planDigest: normalizedRequestHash(planningSections(values.planningApproval as Record<string, unknown>)) };
  }
  return { values, unmet, ...(archiveSchedule && { archiveSchedule }), ...(reportingBlocker && { reportingBlocker }) };
}

// Evaluate only the forward transition in the caller's authorized workflow
// snapshot. Evidence sufficiency never confers command authority.
export async function workflowEvidenceGate(tx: Prisma.TransactionClient, scope: {
  firmId: string; clientId: string; engagementId: string;
}, actorId: string) {
  const engagement = await tx.engagement.findFirstOrThrow({
    where: { id: scope.engagementId, firmId: scope.firmId, clientId: scope.clientId },
    select: { id: true, firmId: true, clientId: true, state: true, serviceRoute: true, serviceProfileId: true, currency: true, periodStart: true, periodEnd: true },
  });
  const command = permittedCommands(engagement.state, await terminalOutcome(tx, engagement.id))
    .find(candidate => [
      'START_FIELDWORK',
      'SUBMIT_FOR_REVIEW',
      'APPROVE_MANAGER_REVIEW',
      'AUTHORIZE_FINAL_REPORT',
      'RELEASE_FINAL_PACKAGE',
      'LOCK_ARCHIVE',
    ].includes(candidate));
  if (!command) return null;
  const { unmet } = await evaluateEvidence(tx, engagement, command, actorId);
  return { command, unmet: unmet.map(item => item.message) };
}

export async function lifecycleGates(engagementId: string, actorId?: string) {
  const engagement = await db.engagement.findUnique({ where: { id: engagementId }, select: { id: true, firmId: true, clientId: true, serviceRoute: true, serviceProfileId: true, currency: true, state: true, version: true, periodStart: true, periodEnd: true } });
  if (!engagement) throw new NotFoundException('Engagement not found');
  const outcome = await terminalOutcome(db, engagementId);
  const commands = await Promise.all(permittedCommands(engagement.state, outcome).map(async (command) => {
    const result = await evaluateEvidence(db, engagement, command, actorId);
    return { command, ...(result.planDigest ? { planDigest: result.planDigest } : {}),
      ...(result.changedPlanSections ? { changedPlanSections: result.changedPlanSections } : {}), ready: result.unmet.length === 0, requiresReason: transitions[command].requiresReason, unmet: result.unmet };
  }));
  return { state: engagement.state, version: engagement.version, terminalOutcome: outcome, commands };
}

export async function applyLifecycleCommand(engagementId: string, actorId: string, input: unknown, unitOfWork?: UnitOfWork,
  options?: { staffPlanApproval?: true; staffSubmission?: true }) {
  const parsed = lifecycleCommandSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues);
  const body = parsed.data;
  const hash = digest(JSON.stringify({ engagementId, body }));
  const applied = await withUnitOfWork(unitOfWork, async work => {
    const tx = work.client;
    // Serialize commands for this engagement before reading its current state.
    await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid FOR UPDATE`;
    const engagement = await tx.engagement.findUnique({ where: { id: engagementId } });
    if (!engagement) throw new NotFoundException('Engagement not found');
    // Authorize before revealing whether the command applies to the current state.
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId };
    await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
    await requireStaffRole(tx, actorId, commandRoles[body.command], body.command, scope);
    // Check current authority before returning a receipt. Historical starts without
    // an activation or issued mandate retain their existing command contract.
    const commercialStart = body.command === 'START_FIELDWORK' && !!await tx.engagement.findFirst({
      where: { id: engagementId, firmId: scope.firmId, clientId: scope.clientId,
        OR: [{ letterRecord: { isNot: null } }, { activations: { some: {} } }] }, select: { id: true },
    });
    const requiresPartner = commercialStart || body.command === 'REAPPROVE_PLAN';
    const assignment = requiresPartner ? await partnerAssignmentAt(tx, scope, actorId, new Date()) : null;
    if (requiresPartner && !assignment)
      throw new ForbiddenException('Plan approval requires an effective engagement Partner assignment');
    // Work already with the Partner goes back only by the assigned Partner's own decision.
    if (body.command === 'RETURN_FOR_REWORK' && ['PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'].includes(engagement.state) &&
        !await partnerAssignmentAt(tx, scope, actorId, new Date()))
      throw new ForbiddenException('Returning work from Partner approval requires an effective engagement Partner assignment');
    const receipt = await tx.commandReceipt.findUnique({ where: { key: body.idempotencyKey } });
    if (receipt) {
      if (receipt.hash !== hash || receipt.actorId !== actorId || receipt.engagementId !== engagementId) throw new ConflictException('Idempotency key reused');
      return receipt.result;
    }
    const outcome = await terminalOutcome(tx, engagementId);
    if (outcome) throw new ConflictException('The prospect has a recorded terminal rejection');
    const definition = transitions[body.command];
    if (!definition || !definition.from.includes(engagement.state)) {
      throw new ConflictException(`Command ${body.command} is not valid from ${engagement.state}`);
    }
    if (engagement.version !== body.expectedVersion) throw new ConflictException('Engagement changed; reload before saving');
    if (body.command === 'RETURN_FOR_REWORK' && engagement.state === 'DELIVERABLE_RELEASE' && !await reportWithdrawable(tx, scope))
      throw new ConflictException('REPORT_ALREADY_DELIVERED: The report can be withdrawn only before its documents are delivered and before the time to complete the file is over');
    if (definition.requiresReason && !body.reason) throw new BadRequestException('A reason is required for this command');
    const staffSubmission = body.command === 'SUBMIT_FOR_REVIEW' && options?.staffSubmission === true;
    let checked = await evaluateEvidence(tx, engagement, body.command, actorId, true, staffSubmission);
    const review = checked.submissionReview;
    if (staffSubmission && review?.pendingProgram && review.expectedPlanDigest === body.expectedPlanDigest) {
      const saved = await submitAuditWorkprogram(actorId, engagementId, {
        ...review.pendingProgram, submittedProcedureCount: review.submittedProcedures, totalApplicableCount: review.submittedProcedures,
      }, work);
      checked = await evaluateEvidence(tx, engagement, body.command, actorId, true);
      if (saved.version !== review.submissionVersion || checked.values.workprogramSubmissionId !== saved.id)
        throw new ConflictException('The reviewed workprogram changed. Reload before submitting.');
    }
    if (checked.unmet.length) throw new ConflictException(`${checked.unmet[0].code}: ${checked.unmet[0].message}`);
    if ((commercialStart || options?.staffPlanApproval) && body.command === 'START_FIELDWORK' && !checked.initialReview)
      throw new ConflictException('Current terms, an assigned audit team and a matching schedule are required to start fieldwork.');
    const reviewedDigest = body.command === 'SUBMIT_FOR_REVIEW' ? review?.expectedPlanDigest : checked.planDigest;
    if ((requiresPartner || body.expectedPlanDigest !== undefined) &&
        (!reviewedDigest || reviewedDigest !== body.expectedPlanDigest))
      throw new ConflictException('Planning inputs changed or were not reviewed. Reload the current plan before approving.');
    const evidence = checked.values;
    if (checked.archiveSchedule) Object.assign(evidence, checked.archiveSchedule);
    if (assignment) evidence[commercialStart ? 'partnerStaffAssignmentId' : 'renewalAssignmentId'] = assignment.id;
    if (checked.planDigest) evidence.planDigest = checked.planDigest;
    if (body.command === 'SUBMIT_FOR_REVIEW' && body.expectedPlanDigest) evidence.submissionReviewDigest = body.expectedPlanDigest;
    const changed = await tx.engagement.updateMany({
      where: { id: engagementId, state: engagement.state, version: body.expectedVersion },
      data: { state: definition.to, version: { increment: 1 } },
    });
    if (changed.count !== 1) throw new ConflictException('Engagement changed; reload before saving');
    if (definition.evidence === 'DUAL_KEY_CLEARED') {
      // The letter pins the exact accepted proposal and is immutable once written.
      const key1 = await tx.commercialProposal.findFirstOrThrow({ where: { id: String(evidence.key1ProposalId), engagementId, status: 'ACCEPTED' } });
      const engagement = await tx.engagement.findUniqueOrThrow({ where: { id: engagementId }, include: { client: true } });
      const letterText = [
        `ENGAGEMENT LETTER (ISA 210) — ${engagement.name}`,
        `Client: ${engagement.client.name}`,
        `Service: ${key1.service}`,
        `Period: ${key1.periodStart.toISOString().slice(0, 10)} to ${key1.periodEnd.toISOString().slice(0, 10)}`,
        `Agreed fee: ${key1.totalAmount.toFixed(2)} ${key1.currency}`,
        `Proposal revision: ${key1.revision}`,
      ].join('\n');
      await tx.engagementLetterRecord.create({ data: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId, proposalId: key1.id, letterText, issuedBy: actorId } });
    }
    if (definition.to === 'ARCHIVED_READ_ONLY' && body.command === 'LOCK_ARCHIVE') {
      evidence.frozenArchives = await freezeReviewedArchivesForEngagement(tx, {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId,
      });
    }
    const transition = await tx.engagementTransition.create({
      data: {
        engagementId,
        command: body.command,
        fromState: engagement.state,
        toState: definition.to,
        actorId,
        reason: body.reason ?? null,
        evidence: evidence as Prisma.InputJsonValue,
        version: engagement.version,
      },
    });
    if (body.command === 'ACTIVATE_PORTAL') await openClientPortal(tx, actorId, { ...engagement, state: definition.to }, transition.createdAt);
    if (definition.to === 'COMPLIANCE_COUNTDOWN') {
      if (!checked.archiveSchedule) throw new ConflictException('A signed release is required for the archive deadline');
      const dueAt = new Date(checked.archiveSchedule.archiveDueAt);
      await scheduleDeadline(tx, {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId,
        idempotencyKey: `compliance-archive-lock-60d:${engagementId}:v${engagement.version}`,
        eventType: COMPLIANCE_ARCHIVE_LOCK_EVENT,
        classification: 'ENFORCEMENT',
        dueAt,
        payload: {
          engagementId,
          ...checked.archiveSchedule,
          finalReleaseTransitionId: transition.id,
          releasedAt: transition.createdAt.toISOString(),
        },
      });
    }
    await tx.auditEvent.create({ data: { engagementId, actorId, action: `LIFECYCLE_${body.command}`, payload: { from: engagement.state, to: definition.to, reason: body.reason ?? null, ...evidence } } });
    const result = { state: definition.to, version: engagement.version + 1, ...(definition.terminalOutcome ? { terminalOutcome: definition.terminalOutcome } : {}) };
    await tx.commandReceipt.create({ data: { key: body.idempotencyKey, engagementId, actorId, hash, result } });
    return result;
  }).catch(error => {
    if (body.command === 'RELEASE_FINAL_PACKAGE') completionFailure('release', error);
    if (body.command === 'LOCK_ARCHIVE') completionFailure('manual-freeze', error);
    throw error;
  });
  // R23-D01: the release stands even when no balance invoice can be drafted yet.
  if (body.command === 'AUTHORIZE_FINAL_REPORT' && !unitOfWork) await draftBalanceOnRelease(actorId, engagementId);
  return applied;
}

export async function lifecycleHistory(engagementId: string) {
  const engagement = await db.engagement.findUnique({ where: { id: engagementId } });
  if (!engagement) throw new NotFoundException('Engagement not found');
  const [history, outcome] = await Promise.all([
    db.engagementTransition.findMany({ where: { engagementId }, orderBy: { createdAt: 'asc' } }),
    terminalOutcome(db, engagementId),
  ]);
  return { state: engagement.state, version: engagement.version, terminalOutcome: outcome, permittedCommands: permittedCommands(engagement.state, outcome), history };
}

/**
 * Enforces the ISA 230 / M4-08 60-day compliance archive lock when a scheduled deadline becomes due.
 * Transitions eligible COMPLIANCE_COUNTDOWN engagements to ARCHIVED_READ_ONLY, records an immutable
 * EngagementTransition and AuditEvent, and freezes any REVIEWED RecordsArchive containers.
 */
export async function enforceComplianceArchiveDeadline(context: ScheduledDeadlineContext) {
  return freezeDueArchive(context).catch(error => completionFailure('scheduled-freeze', error, context.deadline.correlationId));
}

async function freezeDueArchive(context: ScheduledDeadlineContext) {
  const { client: tx, deadline, now } = context;
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${deadline.engagementId}::uuid FOR UPDATE`;
  const engagement = await tx.engagement.findUnique({
    where: { id: deadline.engagementId },
    select: { id: true, firmId: true, clientId: true, state: true, version: true },
  });
  if (!engagement) {
    return { outcome: 'ENGAGEMENT_MISSING' };
  }
  if (deadline.firmId !== engagement.firmId || deadline.clientId !== engagement.clientId ||
      deadline.eventType !== COMPLIANCE_ARCHIVE_LOCK_EVENT || deadline.classification !== 'ENFORCEMENT') {
    throw new ConflictException('ARCHIVE_RELEASE_MISMATCH: Invalid archive enforcement scope');
  }
  if (engagement.state === 'ARCHIVED_READ_ONLY') {
    return { outcome: 'ALREADY_ARCHIVED', state: engagement.state, version: engagement.version };
  }
  if (engagement.state !== 'COMPLIANCE_COUNTDOWN') {
    return { outcome: 'STATE_NOT_ELIGIBLE', state: engagement.state, version: engagement.version };
  }
  if (!consistentArchiveSchedule(deadline.payload, engagement.id, deadline.dueAt)) {
    throw new ConflictException('ARCHIVE_RELEASE_MISMATCH: Inconsistent archive deadline evidence');
  }
  if (now.getTime() < deadline.dueAt.getTime()) {
    return { outcome: 'NOT_YET_DUE', dueAt: deadline.dueAt.toISOString(), deferred: true };
  }
  // The locked engagement's globally unique ID has already passed the firm/client checks.
  // The composite hold FK enforces that same scope. Only read worker-visible columns.
  const openHold = await tx.engagementHold.findFirst({
    where: { engagementId: engagement.id, releasedAt: null },
    select: { id: true },
  });
  if (openHold) {
    return { outcome: 'DEFERRED_ENGAGEMENT_HOLD', state: engagement.state, version: engagement.version, deferred: true };
  }
  const release = await tx.engagementTransition.findFirst({
    where: {
      engagementId: engagement.id,
      command: 'RELEASE_FINAL_PACKAGE',
      fromState: 'DELIVERABLE_RELEASE',
      toState: 'COMPLIANCE_COUNTDOWN',
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, actorId: true },
  });
  if (!release) {
    return { outcome: 'RELEASE_TRANSITION_MISSING' };
  }

  // Older deadlines had no transition ID. Never substitute a different release
  // when a deadline identifies one, or take the approving actor from the payload.
  const payload = deadline.payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload) &&
      'finalReleaseTransitionId' in payload && payload['finalReleaseTransitionId'] !== release.id) {
    throw new ConflictException('ARCHIVE_RELEASE_MISMATCH: Deadline does not match the committed package release');
  }

  const changed = await tx.engagement.updateMany({
    where: { id: engagement.id, state: 'COMPLIANCE_COUNTDOWN', version: engagement.version },
    data: { state: 'ARCHIVED_READ_ONLY', version: { increment: 1 } },
  });
  if (changed.count !== 1) {
    throw new ConflictException('Engagement changed before scheduled compliance archive lock');
  }

  const evidence = {
    scheduledDeadlineId: deadline.id,
    dueAt: deadline.dueAt.toISOString(),
    enforcedAt: now.toISOString(),
    finalReleaseTransitionId: release.id,
  };
  await tx.engagementTransition.create({
    select: { id: true },
    data: {
      engagementId: engagement.id,
      command: 'LOCK_ARCHIVE',
      fromState: 'COMPLIANCE_COUNTDOWN',
      toState: 'ARCHIVED_READ_ONLY',
      actorId: release.actorId,
      reason: 'Automated 60-day compliance archive lock (ISA 230 / M4-08)',
      evidence: evidence as Prisma.InputJsonValue,
      version: engagement.version,
    },
  });
  await tx.auditEvent.create({
    data: {
      engagementId: engagement.id,
      actorId: release.actorId,
      action: 'LIFECYCLE_LOCK_ARCHIVE_SCHEDULED',
      payload: { from: 'COMPLIANCE_COUNTDOWN', to: 'ARCHIVED_READ_ONLY', ...evidence },
    },
  });
  const frozenArchives = await freezeReviewedArchivesForEngagement(tx, {
    firmId: engagement.firmId,
    clientId: engagement.clientId,
    engagementId: engagement.id,
  });
  return {
    outcome: 'ARCHIVED_READ_ONLY',
    engagementId: engagement.id,
    version: engagement.version + 1,
    frozenArchives,
  };
}
