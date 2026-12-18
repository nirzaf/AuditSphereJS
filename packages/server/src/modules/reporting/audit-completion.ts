import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import { criticalConfirmationCompletionEvidence, unresolvedReviewNotes } from '../fieldwork/public.js';
import { partnerAssignmentAt, planningBasis } from '../governance/public.js';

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
export async function submitAuditWorkprogram(actorId: string, engagementId: string, input: unknown) {
  const body = parseOrThrow(submitAuditWorkprogramSchema, input);
  if (body.submittedProcedureCount !== body.totalApplicableCount) {
    throw new UiError(409, 'WORKPROGRAM_SUBMISSIONS_MISSING', 'All applicable procedures must be submitted before closing the workprogram');
  }

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditCompletionEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedAuthorization(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'SUBMIT_AUDIT_WORKPROGRAM');

    if (engagement.state !== 'FIELDWORK_EXECUTION') {
      throw new UiError(409, 'state.conflict', `Submitting the workprogram requires FIELDWORK_EXECUTION state (current: ${engagement.state})`);
    }
    const finalizedTb = await tx.tbImport.count({
      where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, status: 'FINALIZED' },
    });
    if (!finalizedTb) {
      throw new UiError(409, 'FINALIZED_TRIAL_BALANCE_MISSING', 'A finalized trial balance is required before workprogram submission');
    }
    const assessment = await requireCurrentApprovedPlan(tx, engagement.id);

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

    const submission = await tx.auditWorkprogramSubmission.findFirst({
      where: {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        materialityAssessmentId: assessment.id,
      },
      orderBy: { version: 'desc' },
      select: { id: true, submittedByUserId: true, submittedProcedureCount: true, totalApplicableCount: true },
    });
    if (!submission || submission.submittedProcedureCount !== submission.totalApplicableCount) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSIONS_MISSING', 'Submit the current workprogram set before recording Manager approval');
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

    const approval = await tx.auditWorkprogramApproval.findFirst({
      where: {
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        submission: { materialityAssessmentId: assessment.id },
      },
      orderBy: { version: 'desc' },
      select: { id: true, submission: { select: { submittedByUserId: true, materialityAssessmentId: true } }, approvedByUserId: true },
    });
    if (!approval || approval.approvedByUserId === approval.submission.submittedByUserId) {
      throw new UiError(409, 'WORKPROGRAM_SUBMISSIONS_MISSING', 'An independent Manager workprogram approval bound to current materiality is required before compiling the SRM');
    }

    const latest = await tx.summaryReviewMemorandum.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    const contentSha256 = sha256Hex(JSON.stringify({
      schemaVersion: 'srm.v1',
      firmId: engagement.firmId,
      clientId: engagement.clientId,
      engagementId: engagement.id,
      workprogramApprovalId: approval.id,
      materialityAssessmentId: assessment.id,
      recommendations: body.recommendations,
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
    if (!body.criticalConfirmationsCleared || confirmationEvidence.unresolvedCriticalCount > 0) {
      throw new UiError(409, 'CRITICAL_CONFIRMATIONS_PENDING', 'Resolve all critical third-party confirmations before recording Partner clearance');
    }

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
        criticalConfirmationsCleared: true,
        clearedConfirmationCount: confirmationEvidence.totalCount,
        partnerUserId: actorId,
        version,
      },
      select: {
        id: true, version: true, summaryReviewMemorandumId: true,
        criticalConfirmationsCleared: true, clearedConfirmationCount: true,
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
) {
  const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  const [caseRevision, srm, clearance, opinion] = await Promise.all([
    tx.auditEqrDecision.count({ where: { engagementId: engagement.id } }),
    tx.summaryReviewMemorandum.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { id: true } }),
    tx.auditPartnerClearance.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { id: true } }),
    tx.auditOpinionRecord.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { id: true, reportDigest: true } }),
  ]);

  const reportDeliverableId = opinion?.id ?? null;
  const reportSha256 = opinion?.reportDigest ?? null;
  const factsDigest = sha256Hex(JSON.stringify({
    engagementId: engagement.id,
    engagementVersion: engagement.version,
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
    if (!membership || !await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope)) {
      throw new UiError(403, 'access.denied', 'An authorized independent reviewer membership is required to inspect the EQR review basis');
    }
    return computeEqrReviewBasis(tx, engagement);
  });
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
    await requireScopedAuthorization(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'RECORD_EQR_DECISION');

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

    const now = new Date();
    const [partner, submission, approval, srm, clearance, opinion] = await Promise.all([
      partnerAssignmentAt(tx, scope, actorId, now),
      tx.auditWorkprogramSubmission.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { submittedByUserId: true } }),
      tx.auditWorkprogramApproval.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { approvedByUserId: true } }),
      tx.summaryReviewMemorandum.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { compiledByUserId: true } }),
      tx.auditPartnerClearance.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { partnerUserId: true } }),
      tx.auditOpinionRecord.findFirst({ where: scope, orderBy: { version: 'desc' }, select: { recordedByUserId: true } }),
    ]);

    const conflictedActors = new Set(
      [
        submission?.submittedByUserId,
        approval?.approvedByUserId,
        srm?.compiledByUserId,
        clearance?.partnerUserId,
        opinion?.recordedByUserId,
      ].filter((id): id is string => Boolean(id)),
    );
    if (partner || conflictedActors.has(actorId)) {
      throw new UiError(409, 'EQR_INDEPENDENCE_REQUIRED', 'EQR review must be independent of engagement Partner, preparer, Manager reviewer, and opinion author');
    }

    const basis = await computeEqrReviewBasis(tx, engagement);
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
          reportDeliverableId: basis.reportDeliverableId,
        },
      },
    });

    return decision.id;
  });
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
  const submission = await client.auditWorkprogramSubmission.findFirst({
    where: {
      firmId: scope.firmId,
      clientId: scope.clientId,
      engagementId: scope.engagementId,
      ...(expectedMaterialityAssessmentId ? { materialityAssessmentId: expectedMaterialityAssessmentId } : {}),
    },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      version: true,
      materialityAssessmentId: true,
      submittedProcedureCount: true,
      totalApplicableCount: true,
      submittedByUserId: true,
    },
  });

  if (!submission || submission.totalApplicableCount <= 0 || submission.submittedProcedureCount !== submission.totalApplicableCount) {
    return { submission: null };
  }

  return { submission };
}

/**
 * Governance facade read for `APPROVE_MANAGER_REVIEW`: verifies independent Manager
 * workprogram approval, current Summary Review Memorandum, and cleared critical confirmations.
 */
export async function auditManagerReviewEvidence(
  client: CompletionClient,
  scope: Scope,
  expectedMaterialityAssessmentId?: string,
) {
  const [approval, srm, clearance, confirmations] = await Promise.all([
    client.auditWorkprogramApproval.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: { version: 'desc' },
      select: {
        id: true,
        approvedByUserId: true,
        submission: {
          select: {
            materialityAssessmentId: true,
            submittedProcedureCount: true,
            totalApplicableCount: true,
            submittedByUserId: true,
          },
        },
      },
    }),
    client.summaryReviewMemorandum.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: { version: 'desc' },
      select: { id: true, workprogramApprovalId: true, materialityAssessmentId: true },
    }),
    client.auditPartnerClearance.findFirst({
      where: { firmId: scope.firmId, clientId: scope.clientId, engagementId: scope.engagementId },
      orderBy: { version: 'desc' },
      select: { id: true, summaryReviewMemorandumId: true, criticalConfirmationsCleared: true },
    }),
    criticalConfirmationCompletionEvidence(client, scope),
  ]);

  const validApproval = Boolean(
    approval &&
    approval.submission.totalApplicableCount > 0 &&
    approval.submission.submittedProcedureCount === approval.submission.totalApplicableCount &&
    approval.approvedByUserId !== approval.submission.submittedByUserId &&
    (!expectedMaterialityAssessmentId || approval.submission.materialityAssessmentId === expectedMaterialityAssessmentId),
  );

  const validSrm = Boolean(
    validApproval &&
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
    clearance.criticalConfirmationsCleared &&
    confirmations.unresolvedCriticalCount === 0,
  );

  return {
    workprogramApproval: validApproval && approval ? { id: approval.id } : null,
    srm: validSrm && srm ? { id: srm.id } : null,
    clearance: criticalConfirmationsCleared && clearance ? { id: clearance.id } : null,
    criticalConfirmationsCleared,
  };
}
