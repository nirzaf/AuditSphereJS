import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  WORKPROGRAM_AREAS,
  WORKPROGRAM_CATALOG_CODE,
  WORKPROGRAM_CATALOG_VERSION,
  WORKPROGRAM_DUE_PHASES,
  WORKPROGRAM_PROCEDURES,
  evaluatePhaseReadiness,
  workprogramCatalogDigest,
  type WorkprogramApplicability,
  type WorkprogramCatalogSpec,
  type WorkprogramDuePhase,
  type WorkprogramProcedureStatus,
} from './workprogram-catalog.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

export const setProcedureApplicabilitySchema = z.strictObject({
  applicability: z.enum(['APPLICABLE', 'NOT_APPLICABLE']),
  rationale: z.string().trim().min(10).max(2000),
});

export const submitProcedureWorkSchema = z.strictObject({
  workPerformed: z.string().trim().min(10).max(8000),
  evidenceReferences: z.array(z.string().trim().min(1).max(255)).min(1).max(50),
  conclusion: z.string().trim().min(5).max(4000),
});

export const reviewProcedureWorkSchema = z.strictObject({
  decision: z.enum(['ACCEPT', 'RETURN']),
  rationale: z.string().trim().min(5).max(4000),
});

export const addAdHocProcedureSchema = z.strictObject({
  areaCode: z.string().regex(/^WF-(0[1-9]|1[0-9]|20)$/),
  procedureCode: z.string().regex(/^ADHOC-[A-Z0-9-]{1,24}$/),
  title: z.string().trim().min(5).max(500),
  duePhase: z.enum(WORKPROGRAM_DUE_PHASES),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

async function lockAuditWorkprogramEngagement(tx: Prisma.TransactionClient, engagementId: string) {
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
  // After final release the procedure record is frozen; corrections use linked archive amendments.
  if (engagement.state === 'COMPLIANCE_COUNTDOWN' || engagement.state === 'ARCHIVED_READ_ONLY') {
    throw new UiError(409, 'state.conflict', 'The workprogram is read-only after final release');
  }
  const holds = await tx.engagementHold.count({
    where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
  });
  if (holds > 0) {
    throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve the active engagement hold before modifying workprograms');
  }
  return engagement;
}

async function requireScopedWorkprogramAuthority(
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
    throw new UiError(403, 'access.denied', err instanceof Error ? err.message : 'Authorization failed');
  }
}

/**
 * Returns the authorized Revision 2.3 standard workprogramme catalogue option for an engagement.
 */
export async function listWorkprogramOptions(actorId: string, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  return db.$transaction(async (tx) => {
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { userId: true },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required');
    }

    return {
      options: [
        {
          programCode: WORKPROGRAM_CATALOG_CODE,
          version: WORKPROGRAM_CATALOG_VERSION,
          sourceHash: workprogramCatalogDigest(),
          areaCount: WORKPROGRAM_AREAS.length,
          procedureCount: WORKPROGRAM_PROCEDURES.length,
        },
      ],
    };
  });
}

/**
 * Adopts the complete Revision 2.3 20-area / 165-procedure audit programme onto an audit
 * engagement, pinning its SHA-256 catalog digest. Re-calling on the current version is idempotent.
 */
export async function adoptAuditWorkprogram(
  actorId: string,
  engagementId: string,
  catalog?: WorkprogramCatalogSpec,
) {
  const spec: WorkprogramCatalogSpec = catalog ?? {
    code: WORKPROGRAM_CATALOG_CODE,
    version: WORKPROGRAM_CATALOG_VERSION,
    procedures: WORKPROGRAM_PROCEDURES,
  };
  const catalogSha256 = workprogramCatalogDigest(catalog);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditWorkprogramEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'ADOPT_WORKPROGRAM');

    const latest = await tx.auditWorkprogramAdoption.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
    });
    if (
      latest &&
      latest.catalogCode === spec.code &&
      latest.catalogVersion === spec.version &&
      latest.catalogSha256 === catalogSha256
    ) {
      return {
        adoptionId: latest.id,
        version: latest.version,
        catalogCode: latest.catalogCode,
        catalogVersion: latest.catalogVersion,
        catalogSha256: latest.catalogSha256,
        procedureCount: latest.procedureCount,
      };
    }

    const version = (latest?.version ?? 0) + 1;
    const adoptionId = randomUUID();
    const adoption = await tx.auditWorkprogramAdoption.create({
      data: {
        id: adoptionId,
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        catalogCode: spec.code,
        catalogVersion: spec.version,
        catalogSha256,
        procedureCount: spec.procedures.length,
        adoptedByUserId: actorId,
        version,
      },
    });

    await tx.auditWorkprogramProcedure.createMany({
      data: spec.procedures.map((proc) => ({
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        adoptionId,
        procedureCode: proc.code,
        areaCode: proc.areaCode,
        ordinal: proc.ordinal,
        title: proc.title,
        duePhase: proc.duePhase,
        isAdHoc: false,
        createdByUserId: actorId,
      })),
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_ADOPTED',
        payload: {
          adoptionId,
          version,
          catalogCode: spec.code,
          catalogVersion: spec.version,
          catalogSha256,
          procedureCount: spec.procedures.length,
        },
      },
    });

    return {
      adoptionId: adoption.id,
      version: adoption.version,
      catalogCode: adoption.catalogCode,
      catalogVersion: adoption.catalogVersion,
      catalogSha256: adoption.catalogSha256,
      procedureCount: adoption.procedureCount,
    };
  });
}

/**
 * Reads the engagement's adopted 165+ procedure catalogue, latest event state per procedure,
 * and Revision 2.3 phase-gate readiness summary.
 */
export async function getEngagementWorkprogram(actorId: string, engagementId: string) {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');

  return db.$transaction(async (tx) => {
    const engagement = await tx.engagement.findUnique({
      where: { id: idParsed.data },
      select: { id: true, firmId: true, clientId: true },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { userId: true },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required');
    }

    const adoption = await tx.auditWorkprogramAdoption.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
    });
    if (!adoption) {
      return {
        adoption: null,
        areas: WORKPROGRAM_AREAS,
        procedures: [],
        phaseReadiness: evaluatePhaseReadiness([]),
      };
    }

    const procedures = await tx.auditWorkprogramProcedure.findMany({
      where: { engagementId: engagement.id, adoptionId: adoption.id },
      orderBy: { ordinal: 'asc' },
      include: {
        events: {
          orderBy: { revision: 'desc' },
          take: 1,
        },
      },
    });

    const items = procedures.map((proc) => {
      const latest = proc.events[0] ?? null;
      const applicability: WorkprogramApplicability =
        latest?.applicability === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'APPLICABLE';
      const status: WorkprogramProcedureStatus =
        applicability === 'NOT_APPLICABLE'
          ? 'NOT_APPLICABLE'
          : (latest?.status as WorkprogramProcedureStatus | undefined) ?? 'OPEN';
      return {
        id: proc.id,
        procedureCode: proc.procedureCode,
        areaCode: proc.areaCode,
        ordinal: proc.ordinal,
        title: proc.title,
        duePhase: proc.duePhase as WorkprogramDuePhase,
        isAdHoc: proc.isAdHoc,
        applicability,
        status,
        revision: latest?.revision ?? 0,
        lastActorUserId: latest?.actorUserId ?? null,
        lastUpdatedAt: latest?.occurredAt.toISOString() ?? null,
      };
    });

    const phaseReadiness = evaluatePhaseReadiness(
      items.map((i) => ({
        code: i.procedureCode,
        duePhase: i.duePhase,
        applicability: i.applicability,
        status: i.status,
      })),
    );

    return {
      adoption: {
        id: adoption.id,
        version: adoption.version,
        catalogCode: adoption.catalogCode,
        catalogVersion: adoption.catalogVersion,
        catalogSha256: adoption.catalogSha256,
        procedureCount: items.length,
        adoptedByUserId: adoption.adoptedByUserId,
        adoptedAt: adoption.adoptedAt.toISOString(),
      },
      areas: WORKPROGRAM_AREAS,
      procedures: items,
      phaseReadiness,
    };
  });
}

async function resolveAdoptedProcedure(
  tx: Prisma.TransactionClient,
  engagementId: string,
  procedureCode: string,
) {
  const adoption = await tx.auditWorkprogramAdoption.findFirst({
    where: { engagementId },
    orderBy: { version: 'desc' },
    select: { id: true },
  });
  if (!adoption) {
    throw new UiError(409, 'WORKPROGRAM_NOT_ADOPTED', 'Adopt the engagement audit workprogram before recording procedure work');
  }
  const proc = await tx.auditWorkprogramProcedure.findUnique({
    where: { adoptionId_procedureCode: { adoptionId: adoption.id, procedureCode } },
    include: {
      events: {
        orderBy: { revision: 'desc' },
        take: 1,
      },
    },
  });
  if (!proc) throw new UiError(404, 'not.found', `Procedure ${procedureCode} not found in the adopted workprogram`);
  return proc;
}

/**
 * Tailors a canonical or ad-hoc procedure's applicability (REVIEWER/APPROVER only with rationale).
 */
export async function setProcedureApplicability(
  actorId: string,
  engagementId: string,
  procedureCode: string,
  input: unknown,
) {
  const body = parseOrThrow(setProcedureApplicabilitySchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditWorkprogramEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'TAILOR_WORKPROGRAM');

    const proc = await resolveAdoptedProcedure(tx, engagement.id, procedureCode);
    const latest = proc.events[0] ?? null;
    const revision = (latest?.revision ?? 0) + 1;
    const nextStatus: WorkprogramProcedureStatus =
      body.applicability === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'OPEN';

    const event = await tx.auditWorkprogramProcedureEvent.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        procedureId: proc.id,
        revision,
        eventKind: 'SET_APPLICABILITY',
        applicability: body.applicability,
        status: nextStatus,
        workPerformed: latest?.workPerformed ?? '',
        evidenceReferences: latest?.evidenceReferences ?? [],
        conclusion: latest?.conclusion ?? '',
        rationale: body.rationale,
        actorUserId: actorId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_PROCEDURE_TAILORED',
        payload: {
          procedureCode,
          revision,
          applicability: body.applicability,
          rationale: body.rationale,
        },
      },
    });

    return { procedureCode, revision, applicability: event.applicability, status: event.status };
  });
}

/**
 * Submits procedure execution work, evidence references, and conclusion for independent review.
 */
export async function submitProcedureWork(
  actorId: string,
  engagementId: string,
  procedureCode: string,
  input: unknown,
) {
  const body = parseOrThrow(submitProcedureWorkSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditWorkprogramEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'SUBMIT_PROCEDURE_WORK');

    const proc = await resolveAdoptedProcedure(tx, engagement.id, procedureCode);
    const latest = proc.events[0] ?? null;
    if (latest?.applicability === 'NOT_APPLICABLE') {
      throw new UiError(409, 'state.conflict', `Procedure ${procedureCode} is marked NOT_APPLICABLE`);
    }
    const revision = (latest?.revision ?? 0) + 1;

    const event = await tx.auditWorkprogramProcedureEvent.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        procedureId: proc.id,
        revision,
        eventKind: 'SUBMIT_WORK',
        applicability: 'APPLICABLE',
        status: 'SUBMITTED',
        workPerformed: body.workPerformed,
        evidenceReferences: body.evidenceReferences,
        conclusion: body.conclusion,
        rationale: '',
        actorUserId: actorId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_PROCEDURE_SUBMITTED',
        payload: {
          procedureCode,
          revision,
          evidenceCount: body.evidenceReferences.length,
        },
      },
    });

    return { procedureCode, revision, applicability: event.applicability, status: event.status };
  });
}

/**
 * Records an independent reviewer disposition (`ACCEPT` -> REVIEWED, `RETURN` -> RETURNED).
 * Refuses self-review by the preparer who submitted the latest revision.
 */
export async function reviewProcedureWork(
  actorId: string,
  engagementId: string,
  procedureCode: string,
  input: unknown,
) {
  const body = parseOrThrow(reviewProcedureWorkSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditWorkprogramEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'REVIEW_PROCEDURE_WORK');

    const proc = await resolveAdoptedProcedure(tx, engagement.id, procedureCode);
    const latest = proc.events[0] ?? null;
    if (!latest || latest.eventKind !== 'SUBMIT_WORK' || latest.status !== 'SUBMITTED') {
      throw new UiError(409, 'state.conflict', `Procedure ${procedureCode} does not have a submitted work revision awaiting review`);
    }
    if (latest.actorUserId === actorId) {
      throw new UiError(409, 'WORKPROGRAM_SELF_REVIEW_FORBIDDEN', 'Independent procedure review cannot be performed by the preparer who submitted it');
    }

    const revision = latest.revision + 1;
    const status = body.decision === 'ACCEPT' ? 'REVIEWED' : 'RETURNED';
    const eventKind = body.decision === 'ACCEPT' ? 'REVIEW_ACCEPT' : 'REVIEW_RETURN';

    const event = await tx.auditWorkprogramProcedureEvent.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        procedureId: proc.id,
        revision,
        eventKind,
        applicability: 'APPLICABLE',
        status,
        workPerformed: latest.workPerformed,
        evidenceReferences: latest.evidenceReferences ?? [],
        conclusion: latest.conclusion,
        rationale: body.rationale,
        actorUserId: actorId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: body.decision === 'ACCEPT' ? 'AUDIT_WORKPROGRAM_PROCEDURE_REVIEWED' : 'AUDIT_WORKPROGRAM_PROCEDURE_RETURNED',
        payload: {
          procedureCode,
          revision,
          decision: body.decision,
        },
      },
    });

    return { procedureCode, revision, applicability: event.applicability, status: event.status };
  });
}

/**
 * Adds an engagement-specific ad-hoc procedural step while preserving all 165 source procedures.
 */
export async function addAdHocProcedure(actorId: string, engagementId: string, input: unknown) {
  const body = parseOrThrow(addAdHocProcedureSchema, input);

  return db.$transaction(async (tx) => {
    const engagement = await lockAuditWorkprogramEngagement(tx, engagementId);
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'ADD_ADHOC_PROCEDURE');

    const adoption = await tx.auditWorkprogramAdoption.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { id: true },
    });
    if (!adoption) {
      throw new UiError(409, 'WORKPROGRAM_NOT_ADOPTED', 'Adopt the engagement audit workprogram before inserting ad-hoc procedures');
    }

    const dup = await tx.auditWorkprogramProcedure.findUnique({
      where: { adoptionId_procedureCode: { adoptionId: adoption.id, procedureCode: body.procedureCode } },
      select: { id: true },
    });
    if (dup) {
      throw new UiError(409, 'state.conflict', `Procedure code ${body.procedureCode} already exists on this adopted workprogram`);
    }

    const lastProc = await tx.auditWorkprogramProcedure.findFirst({
      where: { adoptionId: adoption.id },
      orderBy: { ordinal: 'desc' },
      select: { ordinal: true },
    });
    const ordinal = (lastProc?.ordinal ?? WORKPROGRAM_PROCEDURES.length) + 1;

    const proc = await tx.auditWorkprogramProcedure.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        adoptionId: adoption.id,
        procedureCode: body.procedureCode,
        areaCode: body.areaCode,
        ordinal,
        title: body.title,
        duePhase: body.duePhase,
        isAdHoc: true,
        createdByUserId: actorId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_ADHOC_ADDED',
        payload: {
          procedureId: proc.id,
          procedureCode: proc.procedureCode,
          areaCode: proc.areaCode,
          duePhase: proc.duePhase,
        },
      },
    });

    return {
      id: proc.id,
      procedureCode: proc.procedureCode,
      areaCode: proc.areaCode,
      ordinal: proc.ordinal,
      title: proc.title,
      duePhase: proc.duePhase,
      isAdHoc: proc.isAdHoc,
    };
  });
}
