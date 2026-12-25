import { coversOutstandingCases, latestHoldingNotice, verifiedHoldingNotice } from './holding-letter.js';
import { opinionsSinceReturn } from './partner-return.js';
import { reportEvidenceBlockers } from './report-evidence.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuditWorkprogramSubmission, Prisma } from '../../generated/prisma/client.js';
import { withUnitOfWork, type UnitOfWork } from '../../platform/unit-of-work.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  criticalConfirmationCompletionEvidence,
  describeGate,
  memorandumSummary,
  type MemorandumSection,
  evaluateWorkprogramGate,
  fieldworkCompletionSnapshot,
  fieldworkMembershipDigest,
  loadWorkprogramReadiness,
  unresolvedReviewNotes,
} from '../fieldwork/public.js';
import { archiveEnforcementAttempt, pendingReleaseCutoffs, approvedPeriodWorkprogramBasis, completionPlan, partnerAssignmentAt, planningBasis } from '../governance/public.js';
import { completionSignature, requireCommittedAuditFreeze } from './records-archive.js';
import { engagementSettingsAt } from '../../platform/firm-settings.js';
import { archiveAssemblyClock } from './archive-assembly-clock.js';
import { auditBundleSelection, buildAuditBundleZip } from './audit-bundle-archive.js';
import { CONFIRMATION_OPINION_EFFECTS, confirmationClearance, confirmationOpinionBlocker } from './confirmation-opinion.js';
import { canEditEqrApplicability, currentEqrApplicability, eqrDecisionClosed, eqrIndependenceConflicts, eqrSigningEvidence, recordEqrApplicability } from './eqr-applicability.js';
import { verifyReportSignature } from '../../platform/report-signing.js';
import { firmReportSigningStatus } from './report-signers.js';

type CompletionClient = typeof db | Prisma.TransactionClient;

const sha256Hex = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().regex(/^[a-f0-9]{64}$/);

export const submitAuditWorkprogramSchema = z.strictObject({
  programCode: z.string().trim().min(1).max(80),
  programVersion: z.number().int().min(1),
  totalApplicableCount: z.number().int().min(1),
  submittedProcedureCount: z.number().int().min(1),
});

export const approveAuditWorkprogramSchema = z.strictObject({
  rationale: z.string().trim().min(1).max(2000),
});

export const compileSrmSchema = z.strictObject({
  recommendations: z.string().trim().max(8000).default(''),
});

export const recordPartnerClearanceSchema = z.strictObject({
  srmId: uuid,
  keyRiskAreasComment: z.string().trim().max(2000).default(''),
  notesComment: z.string().trim().max(2000).default(''),
  criticalConfirmationsCleared: z.boolean().default(true),
  // R23-D05: the Partner's ISA 705 decision when a Critical reply is missing.
  confirmationEffect: z.strictObject({
    opinion: z.enum(CONFIRMATION_OPINION_EFFECTS),
    rationale: z.string().trim().min(10).max(2000),
  }).optional(),
});

export const recordEqrDecisionSchema = z.strictObject({
  status: z.enum(['IN_PROGRESS', 'CHANGES_REQUESTED', 'CONCURRED']),
  notes: z.string().max(8000),
  findingsDiscussed: z.boolean(),
  requestKey: uuid,
  expectedCaseRevision: z.number().int().min(0),
  expectedFactsDigest: sha,
  expectedReportDeliverableId: uuid.nullable(),
  expectedReportSha256: sha.nullable(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

async function lockAuditCompletionEngagement(tx: Prisma.TransactionClient, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
  const engagement = await tx.engagement.findUnique({
    where: { id: idParsed.data },
    select: {
      id: true, firmId: true, clientId: true, serviceRoute: true, state: true, version: true,
      serviceProfileId: true, currency: true, periodStart: true, periodEnd: true,
      client: { select: { status: true } },
    },
  });
  if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
  if (engagement.serviceRoute !== 'FinancialStatementAudit') {
    throw new UiError(409, 'AUDIT_SERVICE_ROUTE_REQUIRED', 'This command requires the financial-statement audit route');
  }
  if (engagement.client.status === 'ARCHIVED') {
    throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
  }
  const holds = await tx.engagementHold.count({
    where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
  });
  if (holds > 0) {
    throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve the active engagement hold before continuing');
  }
  return { ...engagement, serviceRoute: 'FinancialStatementAudit' as const };
}

async function requireScopedAuthorization(
  tx: Prisma.TransactionClient,
  scope: Scope,
  actorId: string,
  roles: readonly ('PREPARER' | 'REVIEWER' | 'APPROVER')[],
  action: string,
) {
  try {
    await requireCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
    await requireStaffRole(tx, actorId, roles, action, scope);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Authorization failed';
    throw new UiError(403, 'access.denied', message);
  }
}

async function requireCurrentApprovedPlan(tx: Prisma.TransactionClient, engagementId: string) {
  const plan = await planningBasis(tx, engagementId);
  if (!plan.assessment || !plan.independent) {
    throw new UiError(409, 'APPROVED_MATERIALITY_MISSING', 'Current independently approved materiality is required');
  }
  if (!plan.current) {
    throw new UiError(409, 'MATERIALITY_STALE', 'Recalculate and approve materiality against the current source before continuing');
  }
  return plan.assessment;
}

/**
 * Records full assigned workprogram procedure submission for a fieldwork engagement
 * (required before `SUBMIT_FOR_REVIEW`).
 */
export async function submitAuditWorkprogram(actorId: string, engagementId: string, input: unknown, work?: UnitOfWork) {
  const body = parseOrThrow(submitAuditWorkprogramSchema, input);

  return withUnitOfWork(work, async ({ client: tx }) => {
    const engagement = await lockAuditCompletionEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedAuthorization(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'SUBMIT_AUDIT_WORKPROGRAM');

    if (engagement.state !== 'FIELDWORK_EXECUTION') {
      throw new UiError(409, 'state.conflict', `Submitting the workprogram requires FIELDWORK_EXECUTION state (current: ${engagement.state})`);
    }
    const finalizedTb = await tx.tbImport.count({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, status: 'FINALIZED' },
    });
    const assessment = finalizedTb ? await requireCurrentApprovedPlan(tx, engagement.id)
      : await approvedPeriodWorkprogramBasis(tx, engagement, actorId);
    if (!assessment) {
      throw new UiError(409, 'FINALIZED_TRIAL_BALANCE_MISSING',
        'A finalized trial balance or a verified reporting-period balance under a current approved plan is required before workprogram submission');
    }

    // Counts come from the adopted procedures' latest events, never from the request body.
    const readiness = await loadWorkprogramReadiness(tx, scope);
    if (!readiness.adoption) {
      throw new UiError(409, 'WORKPROGRAM_NOT_ADOPTED', 'Adopt the engagement workprogram before submitting it');
    }
    if (readiness.adoption.catalogCode !== body.programCode || readiness.adoption.catalogVersion !== body.programVersion) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSION_STALE', 'The submitted programme is not the engagement\'s current adopted workprogram');
    }
    const gate = evaluateWorkprogramGate(readiness, 'FIELDWORK_SUBMISSION');
    if (!gate.ready) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSIONS_MISSING', describeGate('FIELDWORK_SUBMISSION', gate));
    }
    if (body.totalApplicableCount !== gate.applicableCount || body.submittedProcedureCount !== gate.satisfiedCount) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSION_STALE', 'Procedure states changed; reload the workprogram and submit again');
    }

    const latest = await tx.auditWorkprogramSubmission.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    const submissionDigest = sha256Hex(JSON.stringify({
      schemaVersion: 'workprogram-submission.v1',
      firmId: engagement.firmId,
      clientId: engagement.clientId,
      engagementId: engagement.id,
      materialityAssessmentId: assessment.id,
      programCode: body.programCode,
      programVersion: body.programVersion,
      submittedProcedureCount: body.submittedProcedureCount,
      totalApplicableCount: body.totalApplicableCount,
      adoptionId: readiness.adoption.id,
      procedureStateDigest: readiness.stateDigest,
      version,
    }));

    const submission = await tx.auditWorkprogramSubmission.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        materialityAssessmentId: assessment.id,
        programCode: body.programCode,
        programVersion: body.programVersion,
        submittedProcedureCount: body.submittedProcedureCount,
        totalApplicableCount: body.totalApplicableCount,
        submissionDigest,
        membershipDigest: fieldworkMembershipDigest(readiness.adoption.id, readiness.procedures),
        submittedByUserId: actorId,
        version,
      },
      select: {
        id: true, version: true, programCode: true, programVersion: true,
        submittedProcedureCount: true, totalApplicableCount: true,
        materialityAssessmentId: true, submissionDigest: true, submittedAt: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_SUBMITTED',
        payload: {
          submissionId: submission.id,
          version: submission.version,
          programCode: submission.programCode,
          programVersion: submission.programVersion,
          materialityAssessmentId: submission.materialityAssessmentId,
          submissionDigest: submission.submissionDigest,
        },
      },
    });

    return submission;
  });
}

// Never fall back to an older submission when the newest one has a different basis.
function latestSubmission(client: CompletionClient, scope: Scope) {
  return client.auditWorkprogramSubmission.findFirst({
    where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, programCode: true, programVersion: true, membershipDigest: true, materialityAssessmentId: true,
      submittedByUserId: true, submittedProcedureCount: true, totalApplicableCount: true },
  });
}

function coversCurrentProgram(submission: Pick<AuditWorkprogramSubmission,
  'programCode' | 'programVersion' | 'membershipDigest' | 'totalApplicableCount' | 'submittedProcedureCount'>,
  readiness: Awaited<ReturnType<typeof loadWorkprogramReadiness>>) {
  const gate = evaluateWorkprogramGate(readiness, 'FIELDWORK_SUBMISSION');
  return submission.programCode === readiness.adoption?.catalogCode &&
    submission.programVersion === readiness.adoption.catalogVersion && submission.totalApplicableCount > 0 &&
    submission.totalApplicableCount === gate.applicableCount && submission.submittedProcedureCount === gate.applicableCount &&
    (submission.membershipDigest === null ||
      submission.membershipDigest === fieldworkMembershipDigest(readiness.adoption.id, readiness.procedures));
}

/**
 * Records independent Manager approval of the current workprogram submission.
 */
export async function approveAuditWorkprogram(actorId: string, engagementId: string, input: unknown) {
  const body = parseOrThrow(approveAuditWorkprogramSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditCompletionEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedAuthorization(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'APPROVE_AUDIT_WORKPROGRAM');

    if (engagement.state !== 'FIELDWORK_EXECUTION' && engagement.state !== 'MANAGERIAL_REVIEW') {
      throw new UiError(409, 'state.conflict', `Manager workprogram approval requires FIELDWORK_EXECUTION or MANAGERIAL_REVIEW (current: ${engagement.state})`);
    }
    const assessment = await requireCurrentApprovedPlan(tx, engagement.id);

    const [submission, readiness] = await Promise.all([latestSubmission(tx, scope), loadWorkprogramReadiness(tx, scope)]);
    if (!submission || submission.materialityAssessmentId !== assessment.id || !coversCurrentProgram(submission, readiness)) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSIONS_MISSING', 'Submit the current workprogram set before recording Manager approval');
    }
    const reviewed = evaluateWorkprogramGate(readiness, 'MANAGER_REVIEW');
    if (!reviewed.ready) {
      throw new UiError(409, 'WORKPROGRAM_REVIEW_INCOMPLETE', describeGate('MANAGER_REVIEW', reviewed));
    }
    if (submission.submittedByUserId === actorId) {
      throw new UiError(409, 'WORKPROGRAM_SELF_APPROVAL_FORBIDDEN', 'Manager workprogram approval must be independent of the preparer');
    }

    const latest = await tx.auditWorkprogramApproval.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;

    const approval = await tx.auditWorkprogramApproval.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        workprogramSubmissionId: submission.id,
        rationale: body.rationale,
        approvedByUserId: actorId,
        version,
      },
      select: {
        id: true, version: true, workprogramSubmissionId: true, rationale: true, approvedByUserId: true, approvedAt: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_APPROVED',
        payload: {
          approvalId: approval.id,
          workprogramSubmissionId: submission.id,
          version: approval.version,
        },
      },
    });

    return approval;
  });
}

/**
 * Compiles a Summary Review Memorandum (SRM) bound to the current approved materiality
 * and current independent Manager workprogram approval.
 */
export async function compileSummaryReviewMemorandum(actorId: string, engagementId: string, input: unknown) {
  const body = parseOrThrow(compileSrmSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditCompletionEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedAuthorization(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'COMPILE_SRM');

    if (engagement.state !== 'MANAGERIAL_REVIEW' && engagement.state !== 'PARTNER_APPROVAL') {
      throw new UiError(409, 'state.conflict', `Compiling the Summary Review Memorandum requires MANAGERIAL_REVIEW or PARTNER_APPROVAL (current: ${engagement.state})`);
    }
    const openNotes = await unresolvedReviewNotes(tx, scope);
    if (openNotes.length > 0) {
      throw new UiError(409, 'OPEN_REVIEW_NOTES', 'Resolve all review notes independently before compiling the Summary Review Memorandum');
    }
    const assessment = await requireCurrentApprovedPlan(tx, engagement.id);

    const { approval } = await managerApprovalEvidence(tx, scope, assessment.id);
    if (!approval) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSIONS_MISSING', 'An independent Manager workprogram approval bound to current materiality is required before compiling the SRM');
    }

    const latest = await tx.summaryReviewMemorandum.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    const { summary, sourceDigest } = await memorandumSummary(tx, scope, assessment.id);
    const contentSha256 = sha256Hex(JSON.stringify({
      schemaVersion: 'srm.v2',
      firmId: engagement.firmId,
      clientId: engagement.clientId,
      engagementId: engagement.id,
      workprogramApprovalId: approval.id,
      materialityAssessmentId: assessment.id,
      recommendations: body.recommendations,
      summary,
      version,
    }));

    const srm = await tx.summaryReviewMemorandum.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        workprogramApprovalId: approval.id,
        materialityAssessmentId: assessment.id,
        recommendations: body.recommendations,
        summary,
        sourceDigest,
        contentSha256,
        compiledByUserId: actorId,
        version,
      },
      select: {
        id: true, version: true, workprogramApprovalId: true, materialityAssessmentId: true,
        recommendations: true, contentSha256: true, compiledByUserId: true, compiledAt: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_SRM_COMPILED',
        payload: {
          srmId: srm.id,
          version: srm.version,
          workprogramApprovalId: srm.workprogramApprovalId,
          contentSha256: srm.contentSha256,
        },
      },
    });

    return srm;
  });
}

/**
 * Records Engagement Partner clearance bound to the current SRM and verified
 * clearance of critical confirmation returns.
 */
export async function recordPartnerClearance(actorId: string, engagementId: string, input: unknown) {
  const body = parseOrThrow(recordPartnerClearanceSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditCompletionEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedAuthorization(tx, scope, actorId, ['APPROVER'], 'RECORD_PARTNER_CLEARANCE');
    const now = new Date();
    const [user, partner] = await Promise.all([
      tx.user.findUnique({ where: { id: actorId }, select: { active: true, role: true } }),
      partnerAssignmentAt(tx, scope, actorId, now),
    ]);
    if (!user?.active || user.role !== 'APPROVER' || !partner) {
      throw new UiError(409, 'REPORT_PARTNER_AUTHORITY_REQUIRED', 'An active Engagement Partner assignment and APPROVER role are required for Partner clearance');
    }

    if (engagement.state !== 'MANAGERIAL_REVIEW' && engagement.state !== 'PARTNER_APPROVAL') {
      throw new UiError(409, 'state.conflict', `Partner clearance requires MANAGERIAL_REVIEW or PARTNER_APPROVAL (current: ${engagement.state})`);
    }
    const assessment = await requireCurrentApprovedPlan(tx, engagement.id);

    const latestSrm = await tx.summaryReviewMemorandum.findFirst({
      where: {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        materialityAssessmentId: assessment.id,
      },
      orderBy: { version: 'desc' },
      select: { id: true, version: true },
    });
    if (!latestSrm || latestSrm.id !== body.srmId) {
      throw new UiError(409, 'SRM_STALE', 'Clearance must bind to the latest current Summary Review Memorandum');
    }

    const confirmationEvidence = await criticalConfirmationCompletionEvidence(tx, scope);
    const effect = body.confirmationEffect ?? null;
    const pending = (message: string) => new UiError(409, 'CRITICAL_CONFIRMATIONS_PENDING', message);
    if (!effect && (!body.criticalConfirmationsCleared || confirmationEvidence.unresolvedCriticalCount > 0))
      throw pending('Resolve all critical third-party confirmations before recording Partner clearance, or record the effect of the missing replies on the opinion');
    if (effect && !confirmationEvidence.unresolvedCriticalCount)
      throw pending('Every critical confirmation has a reviewed reply. Record the clearance without an effect on the opinion');
    if (effect && confirmationEvidence.awaitingCriticalCount)
      throw pending('Approve each critical request and record and review its outcome before deciding the effect on the opinion');

    const latest = await tx.auditPartnerClearance.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;

    const clearance = await tx.auditPartnerClearance.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        summaryReviewMemorandumId: latestSrm.id,
        keyRiskAreasComment: body.keyRiskAreasComment,
        notesComment: body.notesComment,
        criticalConfirmationsCleared: !effect,
        clearedConfirmationCount: confirmationEvidence.totalCount - confirmationEvidence.unresolvedCriticalCount,
        unresolvedCriticalCaseIds: confirmationEvidence.unresolvedCriticalCaseIds,
        opinionEffect: effect?.opinion ?? null,
        opinionEffectRationale: effect?.rationale ?? null,
        partnerUserId: actorId,
        version,
      },
      select: {
        id: true, version: true, summaryReviewMemorandumId: true,
        criticalConfirmationsCleared: true, clearedConfirmationCount: true,
        unresolvedCriticalCaseIds: true, opinionEffect: true, opinionEffectRationale: true,
        partnerUserId: true, clearedAt: true,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_PARTNER_CLEARANCE_RECORDED',
        payload: {
          clearanceId: clearance.id,
          summaryReviewMemorandumId: latestSrm.id,
          clearedConfirmationCount: clearance.clearedConfirmationCount,
          ...(effect && { opinionEffect: effect.opinion, unresolvedCriticalCaseIds: clearance.unresolvedCriticalCaseIds }),
          version: clearance.version,
        },
      },
    });

    return clearance;
  });
}

async function computeEqrReviewBasis(
  tx: Prisma.TransactionClient,
  engagement: { id: string; firmId: string; clientId: string; version: number },
  applicabilityId: string | null,
) {
  const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  const sinceReturn = await opinionsSinceReturn(tx, scope);
  const [caseRevision, srm, clearance, opinion] = await Promise.all([
    tx.auditEqrDecision.count({ where: { engagementId: engagement.id } }),
    tx.summaryReviewMemorandum.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { id: true } }),
    tx.auditPartnerClearance.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { id: true } }),
    tx.auditOpinionRecord.findFirst({ where: { ...scope, ...sinceReturn }, orderBy: { version: 'desc' }, select: { id: true, reportDigest: true } }),
  ]);

  const reportDeliverableId = opinion?.id ?? null;
  const reportSha256 = opinion?.reportDigest ?? null;
  const factsDigest = sha256Hex(JSON.stringify({
    engagementId: engagement.id,
    engagementVersion: engagement.version,
    applicabilityId,
    latestSrmId: srm?.id ?? null,
    latestClearanceId: clearance?.id ?? null,
    reportDeliverableId,
    reportSha256,
  }));

  return { caseRevision, factsDigest, reportDeliverableId, reportSha256 };
}

/**
 * Loads the server-authoritative EQR review basis for `apps/ui/src/app/features/audit/eqr-decision.ts`.
 */
export async function getEqrReviewBasis(actorId: string, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  return db.$transaction(async (tx) => {
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true, version: true },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const membership = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, role: { in: ['REVIEWER', 'APPROVER'] }, user: { active: true } },
      select: { userId: true },
    });
    if (!membership || !await canOpenEqrBasis(tx, scope, actorId)) {
      throw new UiError(403, 'access.denied', 'An authorized independent reviewer membership is required to inspect the EQR review basis');
    }
    const applicability = await currentEqrApplicability(tx, scope);
    return computeEqrReviewBasis(tx, engagement, applicability?.id ?? null);
  });
}

/** The appointed reviewer's EQR_REVIEW grant, or the team's LIFECYCLE_COMMAND, which reads the basis but can never decide. */
async function canOpenEqrBasis(tx: Prisma.TransactionClient, scope: Scope, actorId: string) {
  return await hasCapability(tx, actorId, 'EQR_REVIEW', scope) || await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope);
}

/** Records the quality partner's EQR applicability decision (Revision 2.3 M2-03, R23-D09). */
export function recordEqrApplicabilityDecision(actorId: string, engagementId: string, input: unknown) {
  return recordEqrApplicability(actorId, engagementId, input, lockAuditCompletionEngagement);
}

/**
 * Records an append-only, optimistic-concurrency-checked, idempotent EQR decision
 * by an independent reviewer, returning the recorded decision ID string.
 */
export async function recordEqrDecision(actorId: string, engagementId: string, input: unknown): Promise<string> {
  const body = parseOrThrow(recordEqrDecisionSchema, input);
  if ((body.expectedReportDeliverableId === null) !== (body.expectedReportSha256 === null)) {
    throw new UiError(400, 'request.invalid', 'Report deliverable ID and SHA-256 must be supplied together');
  }
  const normalizedNotes = body.notes.trim();
  if (body.status === 'CHANGES_REQUESTED' && !normalizedNotes) {
    throw new UiError(400, 'request.invalid', 'Review notes are required when requesting changes');
  }

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditCompletionEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    if (!await hasCapability(tx, actorId, 'EQR_REVIEW', scope)) {
      await requireScopedAuthorization(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'RECORD_EQR_DECISION');
    }

    const existing = await tx.auditEqrDecision.findUnique({
      where: { requestKey: body.requestKey },
    });
    if (existing) {
      const sameRequest =
        existing.engagementId === engagement.id &&
        existing.reviewerUserId === actorId &&
        existing.caseRevision === body.expectedCaseRevision + 1 &&
        existing.factsDigest === body.expectedFactsDigest &&
        existing.reportDeliverableId === body.expectedReportDeliverableId &&
        existing.reportSha256 === body.expectedReportSha256 &&
        existing.status === body.status &&
        existing.notes === normalizedNotes &&
        existing.findingsDiscussed === body.findingsDiscussed;
      if (!sameRequest) {
        throw new UiError(409, 'idempotency.conflict', 'This EQR request key was already used with a different basis or payload');
      }
      return existing.id;
    }

    const conflicts = await eqrIndependenceConflicts(tx, scope, actorId, new Date());
    if (conflicts.length) {
      throw new UiError(409, 'EQR_INDEPENDENCE_REQUIRED',
        `EQR review must be independent of engagement Partner, preparer, Manager reviewer, and opinion author: the user ${conflicts.join('; ')}`);
    }
    // Revision 2.3 M2-03: decisions belong to a required review and only its assigned reviewer records them.
    const applicability = await currentEqrApplicability(tx, scope);
    if (!applicability) {
      throw new UiError(409, 'EQR_APPLICABILITY_MISSING', 'The quality partner must record that an engagement quality review is required and appoint its reviewer first');
    }
    if (!applicability.required) {
      throw new UiError(409, 'EQR_NOT_REQUIRED', 'The current applicability decision records that no engagement quality review is required');
    }
    if (applicability.reviewerUserId !== actorId || !await hasCapability(tx, actorId, 'EQR_REVIEW', scope)) {
      throw new UiError(403, 'EQR_REVIEWER_NOT_ASSIGNED', 'Only the assigned engagement quality reviewer records EQR decisions');
    }

    // Use the same immutable decision that the command just checked while holding the
    // engagement lock. A change in rationale still requires the reviewer to refresh.
    const basis = await computeEqrReviewBasis(tx, engagement, applicability.id);
    if (
      basis.caseRevision !== body.expectedCaseRevision ||
      basis.factsDigest !== body.expectedFactsDigest ||
      basis.reportDeliverableId !== body.expectedReportDeliverableId ||
      basis.reportSha256 !== body.expectedReportSha256
    ) {
      throw new UiError(409, 'EQR_BASIS_CHANGED', 'The EQR review basis changed; refresh the basis before recording a decision');
    }

    if (body.status === 'CONCURRED' && (!body.findingsDiscussed || !basis.reportDeliverableId || !basis.reportSha256)) {
      throw new UiError(409, 'EQR_CONCURRENCE_BLOCKED', 'Concurrence requires discussed findings and a recorded audit report opinion digest');
    }

    const decision = await tx.auditEqrDecision.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        requestKey: body.requestKey,
        caseRevision: basis.caseRevision + 1,
        factsDigest: basis.factsDigest,
        reportDeliverableId: basis.reportDeliverableId,
        reportSha256: basis.reportSha256,
        status: body.status,
        notes: normalizedNotes,
        findingsDiscussed: body.findingsDiscussed,
        reviewerUserId: actorId,
      },
      select: { id: true, caseRevision: true, status: true },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_EQR_DECISION_RECORDED',
        payload: {
          decisionId: decision.id,
          requestKey: body.requestKey,
          caseRevision: decision.caseRevision,
          status: decision.status,
          findingsDiscussed: body.findingsDiscussed,
          factsDigest: basis.factsDigest,
          applicabilityId: applicability.id,
          reportDeliverableId: basis.reportDeliverableId,
        },
      },
    });

    return decision.id;
  });
}

/** Derive the next submission exclusively from the current adopted procedures. */
export async function prepareWorkprogramSubmission(client: CompletionClient, scope: Scope) {
  const readiness = await loadWorkprogramReadiness(client, scope);
  const gate = evaluateWorkprogramGate(readiness, 'FIELDWORK_SUBMISSION');
  if (!readiness.adoption || !gate.ready || !gate.applicableCount) return null;
  const latest = await latestSubmission(client, scope);
  return { submissionVersion: (latest?.version ?? 0) + 1, programCode: readiness.adoption.catalogCode,
    programVersion: readiness.adoption.catalogVersion, submittedProcedures: gate.satisfiedCount };
}

/**
 * Governance facade read for `SUBMIT_FOR_REVIEW`: requires a full assigned workprogram submission
 * matching the current approved materiality assessment (if provided).
 */
export async function auditWorkprogramSubmissionEvidence(
  client: CompletionClient,
  scope: Scope,
  expectedMaterialityAssessmentId?: string,
) {
  const submission = await latestSubmission(client, scope);
  if (!submission || (expectedMaterialityAssessmentId && submission.materialityAssessmentId !== expectedMaterialityAssessmentId))
    return { submission: null };
  const readiness = await loadWorkprogramReadiness(client, scope);
  if (!coversCurrentProgram(submission, readiness) || !evaluateWorkprogramGate(readiness, 'FIELDWORK_SUBMISSION').ready)
    return { submission: null };
  return { submission };
}

async function managerApprovalEvidence(client: CompletionClient, scope: Scope, assessmentId?: string) {
  const [approval, submission, readiness] = await Promise.all([
    client.auditWorkprogramApproval.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: { version: 'desc' },
      select: { id: true, workprogramSubmissionId: true, approvedByUserId: true },
    }),
    latestSubmission(client, scope),
    loadWorkprogramReadiness(client, scope),
  ]);
  const reviewed = submission && (!assessmentId || submission.materialityAssessmentId === assessmentId) &&
    coversCurrentProgram(submission, readiness) && evaluateWorkprogramGate(readiness, 'MANAGER_REVIEW').ready;
  if (!reviewed) return { approval: null, reviewedSubmissionId: null };
  const current = approval?.workprogramSubmissionId === submission.id && approval.approvedByUserId !== submission.submittedByUserId;
  return { approval: current ? approval : null, reviewedSubmissionId: submission.id };
}

/**
 * Governance facade read for `APPROVE_MANAGER_REVIEW`: verifies independent Manager
 * workprogram approval, current Summary Review Memorandum, and a Partner clearance that still matches the critical
 * confirmations: all replied, or the missing ones covered by the Partner's recorded effect on the opinion (R23-D05).
 */
export async function auditManagerReviewEvidence(
  client: CompletionClient,
  scope: Scope,
  expectedMaterialityAssessmentId?: string,
) {
  const [{ approval, reviewedSubmissionId }, srm, confirmations] = await Promise.all([
    managerApprovalEvidence(client, scope, expectedMaterialityAssessmentId),
    client.summaryReviewMemorandum.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: { version: 'desc' },
      select: { id: true, workprogramApprovalId: true, materialityAssessmentId: true },
    }),
    confirmationClearance(client, scope),
  ]);
  const { clearance } = confirmations;

  const validSrm = Boolean(
    approval &&
    srm &&
    srm.workprogramApprovalId === approval.id &&
    (!expectedMaterialityAssessmentId || srm.materialityAssessmentId === expectedMaterialityAssessmentId),
  );

  const criticalConfirmationsCleared = Boolean(
    validSrm &&
    srm &&
    clearance &&
    clearance.summaryReviewMemorandumId === srm.id &&
    confirmations.current,
  );

  return {
    reviewedSubmissionId,
    workprogramApproval: approval ? { id: approval.id } : null,
    srm: validSrm && srm ? { id: srm.id } : null,
    clearance: criticalConfirmationsCleared && clearance ? { id: clearance.id, opinionEffect: clearance.opinionEffect } : null,
    criticalConfirmationsCleared,
    criticalConfirmationEvidence: confirmations.evidence,
  };
}

type SummaryReviewMemorandumStaleReason = { code: string; message: string };

export type SummaryReviewMemorandumStatus = {
  state: 'CURRENT' | 'STALE' | 'NOT_COMPILED';
  current: boolean;
  id: string | null;
  version: number | null;
  compiledAt: string | null;
  contentSha256: string | null;
  reasons: SummaryReviewMemorandumStaleReason[];
};

type CompletionPlanningBasis = Awaited<ReturnType<typeof planningBasis>>;

/**
 * AC-24 / CTRL-01: a compiled Summary Review Memorandum is only current while the exact Manager
 * approval, reviewed procedure evidence, independently approved materiality basis and accepted
 * source dataset or mapping it relies on remain current. The memorandum row is append-only history,
 * so staleness is projected here with explicit dependency reasons instead of rewriting the record.
 */
async function loadSummaryReviewMemorandumStatus(
  client: Prisma.TransactionClient,
  scope: Scope,
  preloadedPlanning?: CompletionPlanningBasis,
): Promise<SummaryReviewMemorandumStatus> {
  const [srm, submission, approval, readiness, planning] = await Promise.all([
    client.summaryReviewMemorandum.findFirst({
      where: scope,
      orderBy: [{ version: 'desc' }, { id: 'desc' }],
      select: {
        id: true, version: true, workprogramApprovalId: true, materialityAssessmentId: true,
        contentSha256: true, compiledAt: true, sourceDigest: true,
      },
    }),
    client.auditWorkprogramSubmission.findFirst({
      where: scope,
      orderBy: [{ version: 'desc' }, { id: 'desc' }],
      select: { id: true, materialityAssessmentId: true, submittedByUserId: true, totalApplicableCount: true, submittedProcedureCount: true },
    }),
    client.auditWorkprogramApproval.findFirst({
      where: scope,
      orderBy: [{ version: 'desc' }, { id: 'desc' }],
      select: {
        id: true, workprogramSubmissionId: true, approvedByUserId: true,
        submission: { select: { id: true, programCode: true, programVersion: true, membershipDigest: true, materialityAssessmentId: true, submittedByUserId: true, totalApplicableCount: true, submittedProcedureCount: true } },
      },
    }),
    loadWorkprogramReadiness(client, scope),
    preloadedPlanning ?? planningBasis(client, scope.engagementId),
  ]);

  if (!srm) {
    return {
      state: 'NOT_COMPILED', current: false, id: null, version: null, compiledAt: null, contentSha256: null, reasons: [],
    };
  }

  const reasons: SummaryReviewMemorandumStaleReason[] = [];
  const add = (code: string, message: string) => {
    if (!reasons.some((reason) => reason.code === code)) reasons.push({ code, message });
  };

  if (!planning.assessment) {
    add('MATERIALITY_MISSING', 'The Summary Review Memorandum cannot be current without an independently approved materiality assessment.');
  } else {
    if (!planning.independent) {
      add('MATERIALITY_NOT_INDEPENDENT', 'The materiality assessment no longer has a current independent approval behind the Summary Review Memorandum.');
    }
    if (!planning.current) {
      add('MATERIALITY_STALE', 'The approved materiality basis is stale because the accepted source dataset or mapping changed; recalculate and approve materiality, then recompile the Summary Review Memorandum.');
    }
    if (planning.assessment.id !== srm.materialityAssessmentId) {
      add('MATERIALITY_SUPERSEDED', 'A later materiality assessment superseded the basis this Summary Review Memorandum was compiled from.');
    }
  }

  if (!approval) {
    add('WORKPROGRAM_APPROVAL_MISSING', 'The Manager workprogram approval this Summary Review Memorandum relies on is no longer current.');
  } else {
    if (approval.id !== srm.workprogramApprovalId) {
      add('WORKPROGRAM_APPROVAL_SUPERSEDED', 'A later Manager workprogram approval superseded the approval this Summary Review Memorandum was compiled from.');
    }
    if (planning.assessment && approval.submission.materialityAssessmentId !== planning.assessment.id) {
      add('WORKPROGRAM_APPROVAL_BASIS_STALE', 'The Manager workprogram approval is bound to a different materiality assessment than the current basis.');
    }
    if (approval.approvedByUserId === approval.submission.submittedByUserId) {
      add('WORKPROGRAM_APPROVAL_NOT_INDEPENDENT', 'The Manager workprogram approval is not independent of the submitter.');
    }
    if (!coversCurrentProgram(approval.submission, readiness)) {
      add('WORKPROGRAM_SUBMISSION_INCOMPLETE', 'The approved workprogram submission does not cover the applicable procedure set.');
    }
  }
  if (submission && approval && submission.id !== approval.workprogramSubmissionId) {
    add('WORKPROGRAM_SUBMISSION_SUPERSEDED', 'A later workprogram submission superseded the submission the Summary Review Memorandum was compiled from.');
  }
  if (srm.sourceDigest && (await memorandumSummary(client, scope, srm.materialityAssessmentId)).sourceDigest !== srm.sourceDigest)
    add('SOURCES_CHANGED', 'Risks, adjustments, differences, samples or going concern changed after the Summary Review Memorandum was compiled. Compile it again.');
  const managerGate = evaluateWorkprogramGate(readiness, 'MANAGER_REVIEW');
  if (!managerGate.ready) {
    add('WORKPROGRAM_REVIEW_INCOMPLETE',
      `Procedure evidence changed after the Summary Review Memorandum was compiled: ${describeGate('MANAGER_REVIEW', managerGate)}.`);
  }

  const current = reasons.length === 0;
  return {
    state: current ? 'CURRENT' : 'STALE',
    current,
    id: srm.id,
    version: srm.version,
    compiledAt: srm.compiledAt.toISOString(),
    contentSha256: srm.contentSha256,
    reasons,
  };
}

/** The newest memorandum as the reviewer reads it. One from before the summary existed shows its recommendation only. */
const memorandumView = (memo: { version: number; recommendations: string; summary: Prisma.JsonValue } | undefined) => memo ? { version: memo.version, recommendations: memo.recommendations,
  sections: (memo.summary as { sections: MemorandumSection[] } | null)?.sections ?? [] } : null;

const OPINION_LABELS: Record<string, string> = {
  UNMODIFIED: 'Clean (unmodified)',
  QUALIFIED: 'Qualified',
  ADVERSE: 'Adverse',
  DISCLAIMER: 'Disclaimer of opinion',
};

const OPINION_TYPES = ['UNMODIFIED', 'QUALIFIED', 'ADVERSE', 'DISCLAIMER'] as const;

/**
 * Returns the Manager review readiness summary matching `decodeManagerReview` in
 * `apps/ui/src/app/features/audit/fieldwork-contracts.ts`.
 */
export async function getManagerReviewSummary(actorId: string, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  return db.$transaction(async (tx) => {
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true, state: true },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };

    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { userId: true },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required to view manager review readiness.');
    }

    const [fw, srm, clearance] = await Promise.all([
      fieldworkCompletionSnapshot(tx, scope),
      tx.summaryReviewMemorandum.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: { id: true, version: true, compiledAt: true },
      }),
      tx.auditPartnerClearance.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: { id: true, summaryReviewMemorandumId: true },
      }),
    ]);
    const srmStatus = await loadSummaryReviewMemorandumStatus(tx, scope);

    const blockers: { code: string; label: string; count: number }[] = [];
    if (fw.proceduresNeedingReview > 0) {
      blockers.push({ code: 'procedures-needing-review', label: 'Workprogram procedures need independent review', count: fw.proceduresNeedingReview });
    }
    if (fw.itemTestsNeedingReview > 0) {
      blockers.push({ code: 'item-tests-needing-review', label: 'Manual procedure results need review', count: fw.itemTestsNeedingReview });
    }
    if (fw.selectionsNeedingReview > 0) {
      blockers.push({ code: 'selections-needing-review', label: 'Sample selections need independent review', count: fw.selectionsNeedingReview });
    }
    if (fw.unresolvedReviewThreads > 0) {
      blockers.push({ code: 'unresolved-review-threads', label: 'Unresolved review notes remain open', count: fw.unresolvedReviewThreads });
    }
    if (fw.openConfirmations > 0) {
      blockers.push({ code: 'open-confirmations', label: 'External confirmations remain open', count: fw.openConfirmations });
    }
    if (fw.bankReconciliationsNeedingApproval > 0) {
      blockers.push({ code: 'bank-reconciliation-unapproved', label: 'Bank reconciliation needs approval', count: fw.bankReconciliationsNeedingApproval });
    }
    if (fw.unevaluatedDifferences > 0) {
      blockers.push({ code: 'unevaluated-differences', label: 'Audit difference aggregate requires current review', count: fw.unevaluatedDifferences });
    }
    if (srmStatus.state === 'STALE') {
      blockers.push({
        code: 'summary-review-memorandum-stale',
        label: `Summary Review Memorandum is stale: ${srmStatus.reasons.map((reason) => reason.message).join(' ')}`,
        count: 1,
      });
    }

    const summaryReviewMemorandumState =
      srmStatus.state === 'STALE'
        ? 'STALE'
        : clearance && srm && clearance.summaryReviewMemorandumId === srm.id && srmStatus.current
          ? 'CLEARED'
          : srm
            ? 'COMPILED'
            : 'NOT_GENERATED';

    const completionReady = blockers.length === 0;
    const partnerHandoffReady = completionReady && srmStatus.current;

    return {
      engagementId: engagement.id,
      completionReady,
      partnerHandoffReady,
      applicableProcedures: fw.applicableProcedures,
      proceduresNeedingReview: fw.proceduresNeedingReview,
      itemTestsNeedingReview: fw.itemTestsNeedingReview,
      selectionsNeedingReview: fw.selectionsNeedingReview,
      unresolvedReviewThreads: fw.unresolvedReviewThreads,
      openConfirmations: fw.openConfirmations,
      bankReconciliationsNeedingApproval: fw.bankReconciliationsNeedingApproval,
      unevaluatedDifferences: fw.unevaluatedDifferences,
      summaryReviewMemorandumState,
      summaryReviewMemorandumVersion: srm?.version ?? null,
      summaryReviewMemorandumGeneratedAt: srm?.compiledAt.toISOString() ?? null,
      summaryReviewMemorandumStaleReasons: srmStatus.reasons,
      blockers,
    };
  });
}

/**
 * Returns the full Audit Completion Workspace projection matching `decodeCompletion` in
 * `apps/ui/src/app/features/audit/completion.ts`.
 */
export async function getAuditCompletionWorkspace(actorId: string, engagementId: string, at: Date = new Date()) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  return db.$transaction(async (tx) => {
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true, serviceRoute: true, serviceProfileId: true,
        currency: true, periodStart: true, periodEnd: true, state: true, version: true, client: { select: { status: true } } },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };

    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, role: { in: ['PREPARER', 'REVIEWER', 'APPROVER'] }, user: { active: true } },
      select: { role: true, user: { select: { role: true } } },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement staff scope is required to view completion status.');
    }
    // AC-24: current materiality is an input to the SRM and workprogram approval, never just an early-plan check.
    const planning = await planningBasis(tx, engagement.id);
    const sinceReturn = await opinionsSinceReturn(tx, scope);

    const [
      fw,
      submission,
      approval,
      srm,
      clearance,
      eqr,
      opinion,
      signatureApproval,
      releases,
      candidates,
      pkgBuild,
      amendments,
      holdingLetter,
      specimens,
      seal,
      auditEvents,
      srmHistory,
      complianceDeadline,
      pendingCutoffs,
      openHolds,
      managerEvidence,
    ] = await Promise.all([
      fieldworkCompletionSnapshot(tx, scope),
      tx.auditWorkprogramSubmission.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: { id: true, submittedByUserId: true, totalApplicableCount: true, submittedProcedureCount: true, submittedAt: true },
      }),
      tx.auditWorkprogramApproval.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: { id: true, workprogramSubmissionId: true, approvedByUserId: true, approvedAt: true },
      }),
      tx.summaryReviewMemorandum.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: { id: true, workprogramApprovalId: true, compiledByUserId: true, compiledAt: true },
      }),
      tx.auditPartnerClearance.findFirst({
        where: scope,
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: { id: true, summaryReviewMemorandumId: true, partnerUserId: true, clearedAt: true, unresolvedCriticalCaseIds: true, opinionEffect: true, opinionEffectRationale: true },
      }),
      tx.auditEqrDecision.findFirst({
        where: scope,
        orderBy: [{ caseRevision: 'desc' }, { id: 'desc' }],
        select: { id: true, status: true, reviewerUserId: true, decidedAt: true },
      }),
      tx.auditOpinionRecord.findFirst({
        where: { ...scope, ...sinceReturn },
        orderBy: [{ version: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          opinionType: true,
          basisOfOpinion: true,
          reportDigest: true,
          recordedByUserId: true,
          recordedAt: true,
          version: true,
        },
      }),
      completionSignature(tx, scope, engagement.state),
      tx.auditDeliverableRelease.findMany({
        where: scope,
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        take: 100,
        select: auditBundleSelection,
      }),
      tx.auditReleaseCandidate.findMany({
        where: scope,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 5,
        include: {
          checkpoints: { orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }], take: 1 },
        },
      }),
      tx.financialPackageBuild.findFirst({
        where: scope,
        orderBy: [{ operationId: 'desc' }],
        select: {
          operationId: true,
          operation: { select: { state: true } },
          package: {
            select: {
              id: true,
              calculationHash: true,
              packageDecisions: {
                orderBy: [{ sequence: 'asc' }],
                take: 100,
                select: {
                  id: true,
                  packageId: true,
                  requestHash: true,
                  compositionId: true,
                  stage: true,
                  decision: true,
                  evidenceMode: true,
                  evidenceReference: true,
                  actorId: true,
                  decidedAt: true,
                  sequence: true,
                },
              },
            },
          },
        },
      }),
      tx.auditArchiveAmendment.findMany({
        where: scope,
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
        take: 500,
        include: { events: true },
      }),
      latestHoldingNotice(tx, scope),
      tx.signatureSpecimen.findFirst({
        where: { firmId: scope.firmId, revokedAt: null },
        orderBy: [{ registeredAt: 'desc' }],
        select: { id: true },
      }),
      tx.firmSealSpecimen.findFirst({
        where: { firmId: scope.firmId },
        orderBy: [{ registeredAt: 'desc' }],
        select: { id: true },
      }),
      tx.auditEvent.findMany({
        where: { engagementId: engagement.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 200,
        select: { id: true, actorId: true, action: true, createdAt: true, payload: true },
      }),
      tx.summaryReviewMemorandum.findMany({
        where: scope,
        orderBy: [{ version: 'asc' }, { id: 'asc' }],
        take: 200,
        select: { id: true, version: true, contentSha256: true, compiledAt: true, recommendations: true, summary: true },
      }),
      archiveEnforcementAttempt(tx, scope),
      pendingReleaseCutoffs(tx, scope.firmId, [engagement]),
      tx.engagementHold.count({ where: { ...scope, releasedAt: null } }),
      auditManagerReviewEvidence(tx, scope, planning.assessment?.id),
    ]);

    const routeSupported = engagement.serviceRoute === 'FinancialStatementAudit';
    // A retained case decision is not evidence for a different or unreviewed current report.
    // Use the existing EQR gate as a read only; no report authorization or release changes here.
    const eqrEvidence = routeSupported ? await eqrSigningEvidence(tx, scope, opinion?.reportDigest ?? null, at) : null;
    const currentConcurrence = eqrEvidence !== null && eqrEvidence.required === true && eqrEvidence.unmet === null &&
      eqr?.status === 'CONCURRED' && eqr.id === eqrEvidence.decisionId;
    // Once the report is authorized the recorded decision stands; before that an overtaken "not required" needs a new one.
    const notRequired = eqrEvidence?.required === false && (!eqrEvidence.unmet || eqrDecisionClosed(engagement.state));
    const eqrStatus = !routeSupported ? 'UNAVAILABLE' : notRequired ? 'NOT_REQUIRED'
      : eqrEvidence?.required !== true ? 'NOT_ASSIGNED' : currentConcurrence ? 'CONCURRED'
      : eqr?.status === 'CONCURRED' ? 'RECORDED_CONCURRENCE_NOT_CURRENT' : 'REVIEW_PENDING';
    const eqrStatusDetail = currentConcurrence
      ? 'The recorded concurrence covers the current report. Other approval gates still apply.'
      : notRequired
        ? 'The recorded decision says an independent quality review is not required.'
        : eqrEvidence?.unmet?.message ?? (eqrStatus === 'REVIEW_PENDING' || eqrStatus === 'RECORDED_CONCURRENCE_NOT_CURRENT'
          ? 'Current concurrence is not established. Refresh and review the exact report basis.' : null);

    const serviceRouteAvailability = routeSupported
      ? {
          serviceRoute: engagement.serviceRoute,
          requiredServiceRoute: 'FinancialStatementAudit',
          supported: true,
          status: 'AVAILABLE' as const,
          code: null,
          message: null,
        }
      : {
          serviceRoute: engagement.serviceRoute,
          requiredServiceRoute: 'FinancialStatementAudit',
          supported: false,
          status: 'UNAVAILABLE' as const,
          code: 'AUDIT_SERVICE_ROUTE_REQUIRED',
          message: `Financial-statement audit completion gates are unavailable for service route ${engagement.serviceRoute ?? 'unknown'}: no approved completion profile exists for that route.`,
        };
    const srmStatus = await loadSummaryReviewMemorandumStatus(tx, scope, planning);
    const srmIsCurrent = srmStatus.state === 'CURRENT';
    const partnerIdentity = member.role === 'APPROVER' && member.user.role === 'APPROVER';
    const clearanceState = engagement.state === 'MANAGERIAL_REVIEW' || engagement.state === 'PARTNER_APPROVAL';
    const { criticalCount, unresolvedCriticalCount, awaitingCriticalCount } = managerEvidence.criticalConfirmationEvidence;
    const availableForClearance = clearanceState && openHolds === 0 && engagement.client.status !== 'ARCHIVED';
    const canActAsPartner = routeSupported && availableForClearance && partnerIdentity &&
      await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, at) && !!await partnerAssignmentAt(tx, scope, actorId, at);
    const partnerClearanceBasis = routeSupported ? {
      currentSrmId: srmIsCurrent ? srmStatus.id : null,
      criticalCount,
      unresolvedCriticalCount,
      status: !availableForClearance ? 'UNAVAILABLE' as const : !canActAsPartner ? 'PARTNER_REQUIRED' as const :
        !srmIsCurrent ? 'SRM_REQUIRED' as const : awaitingCriticalCount > 0 ? 'UNRESOLVED_CRITICAL' as const :
          unresolvedCriticalCount > 0 ? 'OPINION_EFFECT_REQUIRED' as const : 'READY_TO_REQUEST' as const,
    } : null;
    const planningCurrent = Boolean(planning.assessment && planning.independent && planning.current);
    const partnerApproved = Boolean(managerEvidence.clearance) && srmIsCurrent && routeSupported;
    const workprogramCurrent = Boolean(
      routeSupported && planningCurrent && managerEvidence.workprogramApproval && submission && approval &&
      approval.workprogramSubmissionId === submission.id,
    );
    const hasApprovedWorkprogram = Boolean(approval);
    const canApproveWorkprogram = Boolean(
      routeSupported && planningCurrent && submission && managerEvidence.reviewedSubmissionId === submission.id &&
      submission.submittedByUserId !== actorId &&
      ['REVIEWER', 'APPROVER'].includes(member.role) &&
      !workprogramCurrent,
    );
    const srmGateDetail = srmStatus.reasons.map((reason) => reason.message).join(' ');
    const plan = routeSupported && ['PARTNER_APPROVAL', 'DELIVERABLE_RELEASE'].includes(engagement.state)
      ? await completionPlan(tx, engagement, actorId) : null;
    const gates = routeSupported
      ? [
          {
            name: 'Workprogram Approval',
            status: workprogramCurrent ? 'COMPLETED' : approval ? 'STALE' : 'PENDING',
            tone: workprogramCurrent ? 'positive' : approval ? 'warning' : 'neutral',
            authority: approval?.approvedByUserId ?? null,
            date: approval?.approvedAt.toISOString() ?? null,
            detail: workprogramCurrent ? null : 'The Manager workprogram approval no longer covers the current review basis.',
          },
          {
            name: 'Summary Review Memorandum',
            status: srmIsCurrent ? 'COMPLETED' : srm ? 'STALE' : 'PENDING',
            tone: srmIsCurrent ? 'positive' : srm ? 'warning' : 'neutral',
            authority: srm?.compiledByUserId ?? null,
            date: srm?.compiledAt.toISOString() ?? null,
            detail: srmIsCurrent ? null : srm ? srmGateDetail : null,
          },
          {
            name: 'Partner Review',
            status: partnerApproved ? 'COMPLETED' : clearance ? 'STALE' : 'PENDING',
            tone: partnerApproved ? 'positive' : clearance ? 'warning' : 'neutral',
            authority: clearance?.partnerUserId ?? null,
            date: clearance?.clearedAt.toISOString() ?? null,
            detail: partnerApproved ? null : clearance ? (srmGateDetail || 'The recorded Partner clearance no longer matches the current Summary Review Memorandum.') : null,
          },
          {
            name: 'Engagement Quality Review',
            status: eqrStatus,
            tone: currentConcurrence ? 'positive' : eqrEvidence?.unmet && !notRequired ? 'warning' : 'neutral',
            authority: eqrEvidence?.reviewerUserId ?? null,
            date: currentConcurrence ? eqr?.decidedAt.toISOString() ?? null : null,
            detail: eqrStatusDetail,
          },
        ]
      : [
          {
            name: 'Financial-statement audit completion',
            status: 'UNAVAILABLE',
            tone: 'warning',
            authority: null,
            date: null,
            detail: serviceRouteAvailability.message,
          },
        ];

    const pkg = pkgBuild?.package ?? null;
    const packageReviews = (pkg?.packageDecisions ?? []).map((d) => ({
      id: d.id,
      financialPackageId: d.packageId,
      packageRevision: d.sequence,
      packageGeneration: 1,
      packageHash: pkg?.calculationHash ?? '',
      financialPackageArtifactId: d.compositionId ?? d.id,
      artifactVersion: String(d.sequence),
      artifactSha256Hex: d.requestHash,
      presentationRevisionId: null,
      presentationCompositionId: d.compositionId,
      compositionManifestDigest: null,
      stage: d.stage,
      decision: d.decision,
      evidenceMode: d.evidenceMode,
      evidenceReference: d.evidenceReference,
      decidedByUserId: d.actorId,
      decidedAt: d.decidedAt.toISOString(),
      sequence: d.sequence,
    }));

    const latestCandidate = candidates[0] ?? null;
    const latestCheckpoint = latestCandidate?.checkpoints[0] ?? null;
    const matchingRelease = latestCandidate?.releaseId
      ? releases.find((r) => r.id === latestCandidate.releaseId) ?? null
      : null;

    const releaseObj = latestCandidate
      ? {
          candidateId: latestCandidate.id,
          candidateStatus: latestCandidate.status === 'ISSUED' ? ('ISSUED' as const) : ('READY' as const),
          targetKind: latestCandidate.targetKind,
          targetRevision: latestCandidate.targetRevision,
          candidateRevision: latestCandidate.revision,
          manifestDigest: latestCandidate.manifestDigest,
          candidateCreatedAt: latestCandidate.createdAt.toISOString(),
          checkpointId: latestCheckpoint?.id ?? null,
          checkpointState: latestCheckpoint ? ('VERIFIED' as const) : ('ABSENT' as const),
          checkpointVerifiedAt: latestCheckpoint?.verifiedAt.toISOString() ?? null,
          checkpointMatchesCandidate: Boolean(
            latestCheckpoint && latestCheckpoint.manifestDigest === latestCandidate.manifestDigest,
          ),
          checkpointReadBackMatchesManifest: Boolean(
            latestCheckpoint && latestCheckpoint.manifestDigest === latestCandidate.manifestDigest,
          ),
          releaseId: matchingRelease?.id ?? null,
          releasedAt: matchingRelease?.issuedAt.toISOString() ?? null,
          releaseCheckpointId: latestCheckpoint?.id ?? null,
          releaseManifestDigest: matchingRelease?.bundleManifestSha256 ?? null,
          releaseMatchesCandidate: Boolean(
            matchingRelease && latestCandidate.status === 'ISSUED',
          ),
          issueState:
            latestCandidate.status === 'ISSUED'
              ? ('ISSUED' as const)
              : ('NOT_ISSUED' as const),
          deliveryDisposition: 'AWAITING_AUTHORIZATION_OR_CONFIGURATION' as const,
        }
      : null;

    const deliverables: {
      id: string;
      kind: string;
      title: string;
      version: number;
      signed: boolean;
      current: boolean;
      contentSha256: string;
      createdAt: string;
      signatureKind: 'NONE' | 'VISUAL' | 'CERTIFICATE';
      certificateSubject: string | null;
    }[] = [];
    if (opinion) {
      const signedThisOpinion = Boolean(signatureApproval && signatureApproval.opinionRecordId === opinion.id);
      const signatureCheck = signedThisOpinion && signatureApproval ? verifyReportSignature(signatureApproval.signedReportBytes) : null;
      deliverables.push({
        id: opinion.id,
        kind: 'INDEPENDENT_AUDITORS_REPORT',
        title: `Independent Auditor's Report (${OPINION_LABELS[opinion.opinionType] ?? opinion.opinionType})`,
        version: opinion.version,
        signed: signedThisOpinion,
        current: true,
        contentSha256: signedThisOpinion && signatureApproval ? signatureApproval.signedReportSha256 : opinion.reportDigest,
        createdAt: opinion.recordedAt.toISOString(),
        signatureKind: signedThisOpinion ? (signatureCheck && signatureCheck.state !== 'NOT_CERTIFICATE_SIGNED' ? 'CERTIFICATE' : 'VISUAL') : 'NONE',
        certificateSubject: signatureCheck?.state === 'VALID' ? signatureCheck.subject : null,
      });
    }
    for (const [index, ml] of fw.managementLetterDeliverables.entries()) {
      deliverables.push({
        id: ml.id,
        kind: 'MANAGEMENT_LETTER',
        title: ml.title,
        version: ml.version,
        signed: false,
        current: index === 0,
        contentSha256: ml.contentSha256,
        createdAt: ml.createdAt,
        signatureKind: 'NONE',
        certificateSubject: null,
      });
    }
    // AC-24: the Angular completion screen reads the SRM deliverable's `current` flag. Every
    // compiled memorandum stays in history; only the current one carries current=true.
    for (const memo of srmHistory) {
      deliverables.push({
        id: memo.id,
        kind: 'SUMMARY_REVIEW_MEMORANDUM',
        title: 'Summary Review Memorandum',
        version: memo.version,
        signed: false,
        current: srmIsCurrent && memo.id === srmStatus.id,
        contentSha256: memo.contentSha256,
        createdAt: memo.compiledAt.toISOString(),
        signatureKind: 'NONE',
        certificateSubject: null,
      });
    }

    const bundleBlockers: string[] = [];
    const confirmationBlocker = routeSupported && opinion && !releases.length
      ? await confirmationOpinionBlocker(tx, scope, opinion.opinionType) : null;
    if (plan?.blocked) {
      gates.unshift({ name: 'Partner plan impact review', status: 'STALE', tone: 'warning',
        authority: null, date: null, detail: plan.message });
      bundleBlockers.push(plan.message);
    }
    if (!opinion) bundleBlockers.push('Partner audit opinion has not been recorded.');
    if (confirmationBlocker) bundleBlockers.push(confirmationBlocker);
    if (!signatureApproval) bundleBlockers.push('D08 Partner signature image and firm seal approval are pending.');
    if (!fw.signedLetters.some((s) => s.verified)) bundleBlockers.push('Verified signed Letter of Representation is pending.');
    if (srm && !srmIsCurrent) bundleBlockers.push('The Summary Review Memorandum is stale; recompile it before releasing the final bundle.');

    const bundleEntries = releases.map((rel) => {
      const built = buildAuditBundleZip(rel);
      return {
        id: rel.id,
        sha256: built.sha256,
        assembledAt: rel.issuedAt.toISOString(),
      };
    });

    // Match the authorized report used by the content guard, even if the latest
    // opinion is different. This observation never creates a scheduler record.
    const cutoff = pendingCutoffs.get(engagement.id);
    const pendingReleaseAssembly = engagement.state !== 'DELIVERABLE_RELEASE' ? null
      : cutoff ? { status: cutoff <= at ? 'OVERDUE' : 'PENDING', dueAt: cutoff.toISOString() }
        : { status: 'UNVERIFIED', dueAt: null };
    const released = engagement.state === 'COMPLIANCE_COUNTDOWN' || engagement.state === 'ARCHIVED_READ_ONLY';
    if (engagement.state === 'ARCHIVED_READ_ONLY' && !signatureApproval?.lockedAt) {
      await requireCommittedAuditFreeze(tx, scope);
    }
    const archiveClock = archiveAssemblyClock({
      opinion: released ? signatureApproval?.opinionRecord ?? null : opinion,
      approval: signatureApproval, deadline: complianceDeadline, now: at, lockedAt: signatureApproval?.lockedAt ?? null,
      // A frozen records profile does not close the engagement's assembly window.
      frozen: engagement.state === 'ARCHIVED_READ_ONLY', engagementState: engagement.state, openHolds,
      rules: await engagementSettingsAt(tx, scope.firmId, scope.engagementId, 'QUALITY', at) });
    const freezeObj = archiveClock ? {
      ...archiveClock,
      amendments: amendments.map((a) => {
        const approvedEv = a.events.find((e) => e.kind === 'APPROVED') ?? null;
        const closedEv = a.events.find((e) => e.kind === 'CLOSED') ?? null;
        return { id: a.id, reason: a.reason, openedAt: approvedEv?.occurredAt.toISOString() ?? null,
          closedAt: closedEv?.occurredAt.toISOString() ?? null };
      }),
    } : null;

    const noticeCurrent = holdingLetter && coversOutstandingCases(holdingLetter.confirmationCaseIds, fw.outstandingConfirmationIds);
    const canManageLetter = routeSupported && !fw.confirmationListTruncated && fw.openConfirmations > 0 &&
      !releases.length && engagement.state !== 'COMPLIANCE_COUNTDOWN' && engagement.state !== 'ARCHIVED_READ_ONLY' &&
      engagement.client.status !== 'ARCHIVED' && member.user.role !== 'ADMIN' && ['REVIEWER', 'APPROVER'].includes(member.role) &&
      await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope, at) &&
      !await tx.engagementHold.findFirst({ where: { ...scope, releasedAt: null }, select: { id: true } });
    const assemblyBlocked = pendingReleaseAssembly && pendingReleaseAssembly.status !== 'PENDING';
    const canRecordLetter = canManageLetter && !noticeCurrent && !assemblyBlocked;
    const recordingWarning = assemblyBlocked && !noticeCurrent && fw.openConfirmations > 0
      ? ' Recording is unavailable because the signed report assembly window is closed or cannot be verified.' : '';
    const canDownload = canManageLetter && !!holdingLetter && !!engagement.periodStart && !!engagement.periodEnd &&
      engagement.periodStart <= engagement.periodEnd && verifiedHoldingNotice(engagement.id, holdingLetter, fw);
    const people = new Map((await tx.user.findMany({
      where: { id: { in: [...new Set([...releases.map(rel => rel.issuedByUserId), ...auditEvents.flatMap(ev => ev.actorId ? [ev.actorId] : [])])] } },
      select: { id: true, displayName: true, email: true },
    })).map(user => [user.id, user.displayName ?? user.email]));
    const locks = releases.map((rel) => ({
      id: rel.id,
      documentKey: 'PORTAL_UPLOADS_FROZEN',
      lockedBy: people.get(rel.issuedByUserId) ?? rel.issuedByUserId,
      lockedAt: rel.portalUploadsFrozenAt.toISOString(),
    }));

    const trail = auditEvents.map((ev) => ({
      at: ev.createdAt.toISOString(),
      kind: ev.action,
      actor: ev.actorId ? people.get(ev.actorId) ?? 'Somebody else' : 'AuditSphere',
      description: ev.action.replace(/_/g, ' '),
      entityId: ev.id,
    }));

    return {
      engagementId: engagement.id,
      serviceRouteAvailability,
      summaryReviewMemorandum: srmStatus,
      memorandum: memorandumView(srmHistory.at(-1)),
      gates,
      representations: fw.representations,
      packageId: pkg?.id ?? null,
      packageStatus: pkgBuild?.operation.state ?? 'NOT_BUILT',
      packageEvidence: pkg
        ? { current: true, message: `Financial package ${pkg.calculationHash.slice(0, 12)} retained.` }
        : null,
      packageReviews,
      partnerApproved,
      partnerClearanceBasis,
      eqrStatus,
      eqrStatusDetail,
      canRecordEqrApplicability: await canEditEqrApplicability(tx, scope, actorId, {
        state: engagement.state, serviceRoute: engagement.serviceRoute, clientStatus: engagement.client.status, openHolds,
      }, at),
      releaseCandidateId: latestCandidate?.id ?? null,
      release: releaseObj,
      canPrepareRelease: Boolean(routeSupported && !plan?.blocked && pkg && opinion && signatureApproval && !latestCandidate && srmIsCurrent && workprogramCurrent && partnerApproved),
      confirmations: fw.confirmations,
      deliverables,
      clearance: clearance
        ? {
            id: clearance.id,
            summaryReviewMemorandumId: clearance.summaryReviewMemorandumId,
            partnerUserId: clearance.partnerUserId,
            clearedAt: clearance.clearedAt.toISOString(),
            missingReplies: clearance.unresolvedCriticalCaseIds.length,
            opinionEffect: clearance.opinionEffect,
            opinionEffectRationale: clearance.opinionEffectRationale,
          }
        : null,
      opinion: opinion && clearance
        ? {
            id: opinion.id,
            partnerClearanceId: clearance.id,
            decidedByUserId: opinion.recordedByUserId,
            decidedAt: opinion.recordedAt.toISOString(),
            opinionType: opinion.opinionType,
            label: OPINION_LABELS[opinion.opinionType] ?? opinion.opinionType,
            focusArea: null,
          }
        : null,
      opinionAreas: routeSupported ? [{ id: engagement.id, code: 'GEN', name: 'General Audit' }] : [],
      shared: fw.sharedLetters,
      signedLetters: fw.signedLetters,
      bundles: { blockers: bundleBlockers, bundles: bundleEntries },
      opinionTypes: !routeSupported || plan?.blocked ? [] :
        OPINION_TYPES.filter(type => !managerEvidence.clearance?.opinionEffect || type === managerEvidence.clearance.opinionEffect),
      pendingReleaseAssembly,
      freeze: freezeObj,
      freezeDays: 60,
      trail,
      trailCoverageNote: 'Append-only audit trail recorded in PostgreSQL for this engagement.',
      locks,
      holdingLetter: holdingLetter
        ? {
            deliverableId: holdingLetter.deliverableId,
            issuedAt: holdingLetter.issuedAt.toISOString(),
            outstandingCount: holdingLetter.outstandingCount,
            // Legacy wire value identifies a notice row only. No provider operation occurred.
            state: 'DISPATCHED',
            canRecord: canRecordLetter,
            canDownload,
            message: fw.confirmationListTruncated ? 'The case list is incomplete. A review copy is unavailable.' :
              'Sending and receipt are unverified.' +
              (noticeCurrent ? '' : ` The outstanding list has changed. Current count is ${fw.openConfirmations}.`) + recordingWarning,
          }
        : fw.openConfirmations > 0 || fw.confirmationListTruncated
          ? {
              deliverableId: null,
              issuedAt: null,
              outstandingCount: fw.openConfirmations,
              state: 'PENDING',
              canRecord: canRecordLetter,
              canDownload: false,
              message: fw.confirmationListTruncated ? 'The case list is incomplete. Recording is unavailable.' :
                `${fw.openConfirmations} open confirmation(s). Recording a notice does not send it.` + recordingWarning,
            }
          : null,
      workprogramApproval: {
        hasApproval: hasApprovedWorkprogram,
        isCurrent: workprogramCurrent,
        approvedAt: approval?.approvedAt.toISOString() ?? null,
        canApprove: canApproveWorkprogram,
      },
      reportSigning: routeSupported
        ? await (async () => {
            const status = await firmReportSigningStatus(tx, engagement.firmId, actorId);
            const specimensReady = Boolean(specimens && seal);
            const [missing] = engagement.state === 'PARTNER_APPROVAL' ? await reportEvidenceBlockers(tx, scope) : [];
            return {
              ...status,
              ready: status.ready && specimensReady && !plan?.blocked && !missing,
              message: plan?.blocked ? plan.message : missing ? missing.message : status.ready && !specimensReady
                ? 'Register both a Partner signature specimen PNG and an official firm seal PNG before signing.'
                : status.message,
            };
          })()
        : {
            mode: 'VISUAL' as const,
            method: 'IMAGE' as const,
            required: false,
            ready: false,
            subject: null,
            notAfter: null,
            message: `Report signing is unavailable: ${serviceRouteAvailability.message}`,
          },
    };
  });
}
