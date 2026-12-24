import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, requireCapability, requireStaffRole, type Scope } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession, requireStaffSession } from '../../platform/staff-session-lock.js';
import { requireAssemblyWindow, withinAssemblyWindow } from './assembly-window.js';
import { sampleObstacle } from './audit-samples.js';
import { readNativeControlledCatalogue } from './native-controlled-catalogue.js';
import { UiError } from '../../platform/ui-errors.js';
import {
  WORKPROGRAM_AREAS,
  WORKPROGRAM_CATALOG_CODE,
  WORKPROGRAM_CATALOG_VERSION,
  WORKPROGRAM_DUE_PHASES,
  WORKPROGRAM_PROCEDURES,
  evaluatePhaseReadiness,
  matchesWorkprogramCopy,
  suggestedAssertions,
  workprogramCatalogDigest,
  type WorkprogramApplicability,
  type WorkprogramCatalogSpec,
  type WorkprogramDuePhase,
  type WorkprogramProcedureStatus,
} from './workprogram-catalog.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');

const procedureSnapshot = z.strictObject({ procedureId: uuid, revision: z.number().int().nonnegative(),
  draftVersion: z.number().int().nonnegative().default(0) });
export const setProcedureApplicabilitySchema = z.strictObject({
  expected: procedureSnapshot.optional(),
  applicability: z.enum(['APPLICABLE', 'NOT_APPLICABLE']),
  rationale: z.string().trim().min(10).max(2000),
});

const draftBatch = z.strictObject({
  drafts: z.array(z.strictObject({
    procedureCode: z.string().min(1).max(32), expected: procedureSnapshot,
    content: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('work'), workPerformed: z.string().max(8000),
        referenceText: z.string().max(14000), conclusion: z.string().max(4000) }),
      z.strictObject({ kind: z.literal('review'), notes: z.string().max(4000) }),
    ]),
  })).min(1).max(10).refine(rows => new Set(rows.map(r => r.expected.procedureId)).size === rows.length),
});

export const submitProcedureWorkSchema = z.strictObject({
  expected: procedureSnapshot.optional(),
  workPerformed: z.string().trim().min(10).max(8000),
  evidenceReferences: z.array(z.string().trim().min(1).max(255)).min(1).max(50),
  conclusion: z.string().trim().min(5).max(4000),
});

export const reviewProcedureWorkSchema = z.strictObject({
  expected: procedureSnapshot.optional(),
  decision: z.enum(['ACCEPT', 'RETURN']),
  rationale: z.string().trim().min(5).max(4000),
});

const libraryReference = z.strictObject({
  versionId: uuid, rowId: uuid, section: z.number().int().min(1).max(20), page: z.number().int().min(1).max(5),
  digest: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true),
});

async function verifyLibraryReference(tx: Prisma.TransactionClient, actor: StaffSessionActor, source: z.infer<typeof libraryReference>) {
  const library = await readNativeControlledCatalogue(actor, {}, undefined, undefined, tx);
  const version = z.object({ programVersionId: uuid, status: z.string(), contentDigest: z.string() });
  const published = z.array(version).parse(library.versions).find(v => v.programVersionId === source.versionId);
  if (published?.status !== 'PUBLISHED' || published.contentDigest !== source.digest)
    throw new UiError(409, 'revision.stale', 'Review the published version before using this procedure.');
  const section = await readNativeControlledCatalogue(actor, { page: String(source.page) }, source.versionId, String(source.section), tx);
  const rows = z.array(z.object({ procedureId: uuid })).parse(section.items);
  if (!rows.some(row => row.procedureId === source.rowId))
    throw new UiError(409, 'revision.stale', 'The selected catalogue entry is unavailable.');
}

export const addAdHocProcedureSchema = z.strictObject({
  areaCode: z.string().regex(/^WF-(0[1-9]|1[0-9]|20)$/),
  procedureCode: z.string().regex(/^ADHOC-[A-Z0-9-]{1,24}$/),
  title: z.string().trim().min(5).max(500),
  duePhase: z.enum(WORKPROGRAM_DUE_PHASES),
  addition: z.strictObject({
    adoptionId: uuid, procedureCount: z.number().int().positive(),
    source: libraryReference.optional(),
    assertion: z.string().trim().min(1).max(250), reason: z.string().trim().min(10).max(2000),
  }).optional(),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

async function workprogramEngagement(tx: Prisma.TransactionClient, engagementId: string, mode: 'read' | 'write') {
  const idParsed = uuid.safeParse(engagementId);
  if (!idParsed.success) throw new UiError(400, 'request.invalid', 'Invalid engagement ID');
  if (mode === 'write') await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${idParsed.data}::uuid FOR UPDATE`;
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

async function requireWorkprogramCopy(tx: Prisma.TransactionClient, scope: Scope,
  adoption: { id: string; catalogCode: string; catalogVersion: number; catalogSha256: string; procedureCount: number }) {
  const baseline = await tx.auditWorkprogramProcedure.findMany({
    where: { ...scope, adoptionId: adoption.id, isAdHoc: false },
    orderBy: { ordinal: 'asc' },
    select: { procedureCode: true, areaCode: true, ordinal: true, title: true, duePhase: true, isAdHoc: true },
  });
  if (!matchesWorkprogramCopy(adoption, baseline))
    throw new UiError(409, 'state.conflict', 'The copied procedures do not match the adopted catalogue. Review the adoption before continuing.');
}

const adoptionReview = z.strictObject({
  catalogCode: z.string().min(1).max(64), catalogVersion: z.number().int().positive(),
  catalogSha256: z.string().regex(/^[a-f0-9]{64}$/), procedureCount: z.number().int().positive(), reviewed: z.literal(true),
});

const firmTemplateReview = z.strictObject({
  adoptionId: uuid, procedureCount: z.number().int().positive(), reviewed: z.literal(true),
  firmTemplate: z.strictObject({
    versionId: uuid, version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().trim().min(10).max(2000),
    rows: z.array(z.strictObject({
      rowId: uuid, areaCode: addAdHocProcedureSchema.shape.areaCode, duePhase: addAdHocProcedureSchema.shape.duePhase,
      title: addAdHocProcedureSchema.shape.title, assertion: z.string().trim().min(1).max(250),
    })).min(1).max(500),
  }),
});

// Never copy protected wording into engagement titles, events or responses. Resolve
// every page on the authorized connection and derive the exact row pins server-side.
async function applyFirmTemplate(actor: StaffSessionActor, engagementId: string, input: unknown) {
  const { adoptionId, procedureCount, firmTemplate: template } = parseOrThrow(firmTemplateReview, input);
  const stale = () => new UiError(409, 'revision.stale', 'Review the complete published template and current workprogram before applying.');
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR SHARE`;
    await lockStaffSession(tx, actor);
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    const scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    if (!actor.staff || scope.firmId !== actor.firmId || !await hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope))
      throw new UiError(403, 'access.denied');
    await requireScopedWorkprogramAuthority(tx, scope, actor.userId, ['REVIEWER', 'APPROVER'], 'ADOPT_WORKPROGRAM');
    if (engagement.state !== 'PORTAL_ACTIVE_PLANNING') throw stale();
    const adoption = await tx.auditWorkprogramAdoption.findFirst({ where: scope, orderBy: { version: 'desc' } });
    if (!adoption || adoption.id !== adoptionId) throw stale();
    const library = await readNativeControlledCatalogue(actor, { version: template.version }, undefined, undefined, tx);
    const selected = z.object({
      selectedVersion: z.object({ programVersionId: uuid, version: z.string(), contentDigest: z.string(),
        status: z.literal('PUBLISHED'), procedureCount: z.number() }),
      sections: z.array(z.object({ sectionNumber: z.number().int(), procedureCount: z.number().int().positive() })).max(20),
    }).safeParse(library);
    if (!selected.success) throw stale();
    const version = selected.data.selectedVersion;
    if (version.programVersionId !== template.versionId || version.version !== template.version ||
        version.contentDigest !== template.digest || version.procedureCount !== template.rows.length ||
        procedureCount + template.rows.length > 5000) throw stale();
    const current = await tx.auditWorkprogramProcedure.findMany({
      where: { ...scope, adoptionId }, orderBy: { ordinal: 'asc' },
      select: { procedureCode: true, ordinal: true, areaCode: true, title: true, isAdHoc: true, duePhase: true, libraryVersionId: true },
    });
    if (current.length !== procedureCount || !matchesWorkprogramCopy(adoption, current) ||
        current.some(p => p.libraryVersionId === template.versionId)) throw stale();
    const codes = new Set(current.map(p => p.procedureCode));
    const additions: Prisma.AuditWorkprogramProcedureCreateManyInput[] = [];
    let ordinal = current.at(-1)!.ordinal;
    let codeNumber = ordinal;
    for (const group of selected.data.sections) {
      for (let offset = 0; offset < group.procedureCount; offset += 100) {
        const page = 1 + offset / 100;
        const section = await readNativeControlledCatalogue(actor, { page: String(page) }, template.versionId, String(group.sectionNumber), tx);
        const items = z.array(z.object({ procedureId: uuid })).parse(section.items);
        if (items.length !== Math.min(100, group.procedureCount - offset)) throw stale();
        for (const item of items) {
          const row = template.rows[additions.length];
          if (row?.rowId !== item.procedureId) throw stale();
          ordinal++;
          while (codes.has('ADHOC-FT-' + (codeNumber + 1))) codeNumber++;
          const procedureCode = 'ADHOC-FT-' + (++codeNumber);
          additions.push({ ...scope, adoptionId, id: randomUUID(), createdByUserId: actor.userId, ordinal,
            procedureCode, isAdHoc: true, title: row.title, assertion: row.assertion, areaCode: row.areaCode,
            duePhase: row.duePhase, additionReason: template.reason, libraryVersionId: template.versionId,
            libraryDigest: template.digest, libraryRowId: item.procedureId, librarySection: group.sectionNumber, libraryPage: page });
        }
      }
    }
    if (additions.length !== template.rows.length) throw stale();
    await tx.auditWorkprogramProcedure.createMany({ data: additions });
    const receipt = { adoptionId, versionId: template.versionId, digest: template.digest, addedCount: additions.length,
      firstCode: additions[0]!.procedureCode };
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: 'AUDIT_WORKPROGRAM_FIRM_TEMPLATE_ADDED', payload: { ...receipt, reviewed: true,
        procedures: additions.map(p => ({ id: p.id, code: p.procedureCode, rowId: p.libraryRowId })) } } });
    await requireStaffSession(tx, actor);
    return receipt;
  });
}

export async function adoptFromEditor(actor: StaffSessionActor, engagementId: string, input: unknown) {
  if (input && typeof input === 'object' && Object.hasOwn(input, 'firmTemplate')) return applyFirmTemplate(actor, engagementId, input);
  // Older staff clients send an empty command. Never accept procedure definitions from the browser.
  if (input === undefined || z.strictObject({}).safeParse(input).success)
    return adoptAuditWorkprogram(actor.userId, engagementId);
  const expected = parseOrThrow(adoptionReview, input);
  return adoptAuditWorkprogram(actor.userId, engagementId, undefined, { actor, expected });
}

/**
 * Adopts the complete Revision 2.3 20-area / 165-procedure audit programme onto an audit
 * engagement, pinning its SHA-256 catalog digest. Re-calling on the current version is idempotent.
 */
export async function adoptAuditWorkprogram(
  actorId: string,
  engagementId: string,
  catalog?: WorkprogramCatalogSpec,
  review?: { actor: StaffSessionActor; expected: z.infer<typeof adoptionReview> },
) {
  const spec: WorkprogramCatalogSpec = catalog ?? {
    code: WORKPROGRAM_CATALOG_CODE,
    version: WORKPROGRAM_CATALOG_VERSION,
    procedures: WORKPROGRAM_PROCEDURES,
  };
  const catalogSha256 = workprogramCatalogDigest(catalog);

  return db.$transaction(async (tx) => {
    if (review) await lockStaffSession(tx, review.actor);
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'ADOPT_WORKPROGRAM');

    if (review) {
      const { actor, expected } = review;
      if (!actor.staff || actor.userId !== actorId || actor.firmId !== scope.firmId || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope))
        throw new UiError(403, 'access.denied');
      if (engagement.state !== 'PORTAL_ACTIVE_PLANNING' || expected.catalogCode !== spec.code ||
          expected.catalogVersion !== spec.version || expected.catalogSha256 !== catalogSha256 || expected.procedureCount !== spec.procedures.length)
        throw new UiError(409, 'state.conflict', 'The catalogue or engagement changed. Review the current version before adopting.');
    }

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
      await requireWorkprogramCopy(tx, scope, latest);
      return {
        adoptionId: latest.id,
        version: latest.version,
        catalogCode: latest.catalogCode,
        catalogVersion: latest.catalogVersion,
        catalogSha256: latest.catalogSha256,
        procedureCount: latest.procedureCount,
      };
    }

    if (latest && (!catalog || latest.catalogCode !== spec.code || latest.catalogVersion >= spec.version))
      throw new UiError(409, 'state.conflict', 'A different catalogue is already pinned to this engagement.');

    await requireAssemblyWindow(tx, scope, engagement.state);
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

    // A supplied library revision must preserve the required template before it can replace an adoption.
    if (catalog) await requireWorkprogramCopy(tx, scope, adoption);

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_ADOPTED',
        payload: {
          ...(review ? { catalogueReviewConfirmed: true } : {}),
          adoptionId,
          version,
          catalogCode: spec.code,
          catalogVersion: spec.version,
          catalogSha256,
          procedureCount: spec.procedures.length,
        },
      },
    });

    if (review) await requireStaffSession(tx, review.actor);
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
      select: { id: true, firmId: true, clientId: true, state: true, serviceRoute: true, client: { select: { status: true } } },
    });
    if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const member = await tx.membership.findFirst({
      where: { ...scope, userId: actorId, user: { active: true } },
      select: { role: true, user: { select: { role: true } } },
    });
    if (!member || !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) {
      throw new UiError(403, 'access.denied', 'Engagement read access is required');
    }

    const adoption = await tx.auditWorkprogramAdoption.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
    });
    if (!adoption) {
      const canAdopt = engagement.serviceRoute === 'FinancialStatementAudit' && engagement.client.status !== 'ARCHIVED' &&
          engagement.state === 'PORTAL_ACTIVE_PLANNING' && member.user.role !== 'ADMIN' &&
          ['REVIEWER', 'APPROVER'].includes(member.role) && await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope) &&
          !await tx.engagementHold.count({ where: { ...scope, releasedAt: null } });
      return {
        canAdopt,
        preview: canAdopt ? {
          catalogCode: WORKPROGRAM_CATALOG_CODE, catalogVersion: WORKPROGRAM_CATALOG_VERSION,
          catalogSha256: workprogramCatalogDigest(), procedureCount: WORKPROGRAM_PROCEDURES.length,
          procedures: WORKPROGRAM_PROCEDURES,
        } : null,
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

    const matchesCatalogue = matchesWorkprogramCopy(adoption, procedures);
    const phaseReadiness = evaluatePhaseReadiness(
      items.map((i) => ({
        code: i.procedureCode,
        duePhase: i.duePhase,
        applicability: i.applicability,
        status: i.status,
      })),
      matchesCatalogue,
    );

    const canAddProcedure = matchesCatalogue && engagement.serviceRoute === 'FinancialStatementAudit' && engagement.client.status !== 'ARCHIVED' &&
        ['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state) && member.user.role !== 'ADMIN' &&
        ['PREPARER', 'REVIEWER', 'APPROVER'].includes(member.role) && items.length < 5000 &&
        await hasCapability(tx, actorId, 'LIFECYCLE_COMMAND', scope) &&
        !(await tx.engagementHold.count({ where: { ...scope, releasedAt: null } }));
    return {
      canAdopt: false,
      canAddProcedure,
      canApplyFirmTemplate: canAddProcedure && engagement.state === 'PORTAL_ACTIVE_PLANNING' &&
        ['REVIEWER', 'APPROVER'].includes(member.role),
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

function phaseAvailable(state: string, due: string) {
  if (state === 'PORTAL_ACTIVE_PLANNING') return due === 'PLANNING_APPROVAL';
  if (state === 'DELIVERABLE_RELEASE') return due === 'POST_SIGNING_BEFORE_RELEASE';
  return ['FIELDWORK_EXECUTION', 'MANAGERIAL_REVIEW', 'PARTNER_APPROVAL'].includes(state) &&
    due !== 'POST_SIGNING_BEFORE_RELEASE';
}

async function mayCorrect(tx: Prisma.TransactionClient, proc: Awaited<ReturnType<typeof resolveAdoptedProcedure>>, actorId: string) {
  const latest = proc.events[0];
  if (!latest || latest.status === 'OPEN') return true;
  if (latest.status !== 'RETURNED') return false;
  const submission = await tx.auditWorkprogramProcedureEvent.findFirst({
    where: { procedureId: proc.id, eventKind: 'SUBMIT_WORK' }, orderBy: { revision: 'desc' }, select: { actorUserId: true },
  });
  return submission?.actorUserId === actorId;
}

// Read one paper at a time. The catalog remains free of evidence text.
export async function procedurePaper(actorId: string, engagementId: string, code: string) {
  return db.$transaction(async tx => {
    const engagement = await workprogramEngagement(tx, engagementId, 'read');
    const scope = { engagementId: engagement.id, firmId: engagement.firmId, clientId: engagement.clientId };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'READ_PROCEDURE_WORK');
    if (!await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) throw new UiError(403, 'access.denied');
    const member = await tx.membership.findFirstOrThrow({ where: { ...scope, userId: actorId }, select: { role: true } });
    const proc = await resolveAdoptedProcedure(tx, engagement.id, code);
    const latest = proc.events[0];
    const status = latest?.status ?? 'OPEN';
    const available = phaseAvailable(engagement.state, proc.duePhase) && await withinAssemblyWindow(tx, scope, engagement.state);
    const canSubmit = available && await mayCorrect(tx, proc, actorId);
    const canReview = available && status === 'SUBMITTED' && latest?.actorUserId !== actorId && ['REVIEWER', 'APPROVER'].includes(member.role);
    const draft = canSubmit || canReview ? await tx.auditProcedureDraft.findFirst({
      where: { ...scope, procedureId: proc.id, ownerUserId: actorId, baseRevision: latest?.revision ?? 0 },
      select: { version: true, workPerformed: true, referenceText: true, conclusion: true, notes: true },
    }) : null;
    return {
      procedureId: proc.id, procedureCode: proc.procedureCode, title: proc.title, revision: latest?.revision ?? 0, status,
      assertion: proc.assertion, suggestedAssertions: proc.assertion ? [] : suggestedAssertions(proc.title), additionReason: proc.additionReason,
      libraryReference: proc.libraryRowId ? { versionId: proc.libraryVersionId, rowId: proc.libraryRowId,
        section: proc.librarySection, page: proc.libraryPage, digest: proc.libraryDigest } : null,
      workPerformed: latest?.workPerformed ?? '', evidenceReferences: latest?.evidenceReferences ?? [],
      conclusion: latest?.conclusion ?? '', rationale: latest?.rationale ?? '',
      canSubmit, canReview, draft,
      canTailor: available && ['OPEN', 'NOT_APPLICABLE'].includes(status) && ['REVIEWER', 'APPROVER'].includes(member.role),
    };
  });
}

async function checkSnapshot(tx: Prisma.TransactionClient, scope: Scope, actorId: string, state: string,
  proc: Awaited<ReturnType<typeof resolveAdoptedProcedure>>, expected: z.infer<typeof procedureSnapshot> | undefined) {
  if (expected && !await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) throw new UiError(403, 'access.denied');
  await requireAssemblyWindow(tx, scope, state);
  // Prior service callers submit unversioned events. The staff editor always pins a paper.
  if (!expected) return;
  if (!phaseAvailable(state, proc.duePhase))
    throw new UiError(409, 'state.conflict', 'This procedure is unavailable in the current audit phase.');
  if (expected.procedureId !== proc.id || expected.revision !== (proc.events[0]?.revision ?? 0))
    throw new UiError(409, 'WORKPROGRAM_PROCEDURE_STALE', 'The procedure changed. Reload the latest revision before continuing.');
  const draft = await tx.auditProcedureDraft.findFirst({
    where: { ...scope, procedureId: proc.id, ownerUserId: actorId, baseRevision: expected.revision }, select: { version: true },
  });
  if ((draft?.version ?? 0) !== expected.draftVersion)
    throw new UiError(409, 'WORKPROGRAM_DRAFT_STALE', 'Your draft changed in another session. Review it before continuing.');
}

export async function saveProcedureDrafts(actor: StaffSessionActor, engagementId: string, input: unknown) {
  const { drafts } = parseOrThrow(draftBatch, input);
  if (!actor.staff) throw new UiError(403, 'access.denied');
  return db.$transaction(async tx => {
    await lockStaffSession(tx, actor);
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    if (engagement.firmId !== actor.firmId) throw new UiError(403, 'access.denied');
    const scope = { firmId: actor.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    const saved = [];
    for (const { procedureCode, expected, content } of drafts) {
      await requireScopedWorkprogramAuthority(tx, scope, actor.userId, content.kind === 'review'
        ? ['REVIEWER', 'APPROVER'] : ['PREPARER', 'REVIEWER', 'APPROVER'], 'SAVE_PROCEDURE_DRAFT');
      const proc = await resolveAdoptedProcedure(tx, scope.engagementId, procedureCode);
      await checkSnapshot(tx, scope, actor.userId, engagement.state, proc, expected);
      const latest = proc.events[0];
      if (content.kind === 'review' ? latest?.status !== 'SUBMITTED' || latest.actorUserId === actor.userId
        : !await mayCorrect(tx, proc, actor.userId)) throw new UiError(409, 'state.conflict', 'This paper is not editable.');
      const key = { ...scope, procedureId: proc.id, ownerUserId: actor.userId, baseRevision: expected.revision };
      const version = expected.draftVersion + 1;
      const data = content.kind === 'review'
        ? { version, workPerformed: '', referenceText: '', conclusion: '', notes: content.notes }
        : { version, workPerformed: content.workPerformed, referenceText: content.referenceText, conclusion: content.conclusion, notes: '' };
      if (!expected.draftVersion) await tx.auditProcedureDraft.create({ data: { ...key, ...data } });
      else {
        const updated = await tx.auditProcedureDraft.updateMany({ where: { ...key, version: expected.draftVersion }, data });
        if (updated.count !== 1) throw new UiError(409, 'WORKPROGRAM_DRAFT_STALE');
      }
      saved.push({ procedureId: proc.id, revision: expected.revision, version });
    }
    await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId: actor.userId,
      action: 'AUDIT_PROCEDURE_DRAFT_SAVED', payload: { saved } } });
    await requireStaffSession(tx, actor);
    return { saved };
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
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'TAILOR_WORKPROGRAM');

    const proc = await resolveAdoptedProcedure(tx, engagement.id, procedureCode);
    const latest = proc.events[0] ?? null;
    await checkSnapshot(tx, scope, actorId, engagement.state, proc, body.expected);
    if (body.expected) {
      const required = body.applicability === 'NOT_APPLICABLE' ? 'OPEN' : 'NOT_APPLICABLE';
      if ((latest?.status ?? 'OPEN') !== required)
        throw new UiError(409, 'state.conflict', 'Only open procedures can be excluded and only excluded procedures can be restored.');
    }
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
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'SUBMIT_PROCEDURE_WORK');

    const proc = await resolveAdoptedProcedure(tx, engagement.id, procedureCode);
    const latest = proc.events[0] ?? null;
    await checkSnapshot(tx, scope, actorId, engagement.state, proc, body.expected);
    if (body.expected && !await mayCorrect(tx, proc, actorId))
      throw new UiError(409, 'state.conflict', 'Only open procedures or work returned to you can be submitted.');
    if (latest?.applicability === 'NOT_APPLICABLE') {
      throw new UiError(409, 'state.conflict', `Procedure ${procedureCode} is marked NOT_APPLICABLE`);
    }
    // Work that waits for its review stays as the reviewer reads it. New work after the review is a new revision and needs a new review.
    if (latest?.status === 'SUBMITTED')
      throw new UiError(409, 'state.conflict', 'This procedure waits for its review. The reviewer returns it before it changes.');
    const untested = await sampleObstacle(tx, scope, proc.id, 'SUBMIT');
    if (untested) throw new UiError(400, 'gate.blocked', untested);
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
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['REVIEWER', 'APPROVER'], 'REVIEW_PROCEDURE_WORK');

    const proc = await resolveAdoptedProcedure(tx, engagement.id, procedureCode);
    const latest = proc.events[0] ?? null;
    await checkSnapshot(tx, scope, actorId, engagement.state, proc, body.expected);
    if (!latest || latest.eventKind !== 'SUBMIT_WORK' || latest.status !== 'SUBMITTED') {
      throw new UiError(409, 'state.conflict', `Procedure ${procedureCode} does not have a submitted work revision awaiting review`);
    }
    if (latest.actorUserId === actorId) {
      throw new UiError(409, 'WORKPROGRAM_SELF_REVIEW_FORBIDDEN', 'Independent procedure review cannot be performed by the preparer who submitted it');
    }

    if (body.decision === 'ACCEPT') {
      const unread = await sampleObstacle(tx, scope, proc.id, 'ACCEPT');
      if (unread) throw new UiError(400, 'gate.blocked', unread);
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
export async function addAdHocProcedure(actorId: string, engagementId: string, input: unknown, actor?: StaffSessionActor) {
  const body = parseOrThrow(addAdHocProcedureSchema, input);

  const source = body.addition?.source;
  return db.$transaction(async (tx) => {
    if (source) {
      if (!actor?.staff || actor.userId !== actorId) throw new UiError(403, 'access.denied');
      await lockStaffSession(tx, actor);
    }
    const engagement = await workprogramEngagement(tx, engagementId, 'write');
    const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
    await requireScopedWorkprogramAuthority(tx, scope, actorId, ['PREPARER', 'REVIEWER', 'APPROVER'], 'ADD_ADHOC_PROCEDURE');

    const adoption = await tx.auditWorkprogramAdoption.findFirst({
      where: { engagementId: engagement.id },
      orderBy: { version: 'desc' },
      select: { id: true, catalogCode: true, catalogVersion: true, catalogSha256: true, procedureCount: true },
    });
    if (!adoption) {
      throw new UiError(409, 'WORKPROGRAM_NOT_ADOPTED', 'Adopt the engagement audit workprogram before inserting ad-hoc procedures');
    }

    // The existing release checklist can be extended before signing without reopening earlier work.
    const releaseChecklist = engagement.state === 'PARTNER_APPROVAL' && body.duePhase === 'POST_SIGNING_BEFORE_RELEASE';
    if (!releaseChecklist && !['PORTAL_ACTIVE_PLANNING', 'FIELDWORK_EXECUTION'].includes(engagement.state))
      throw new UiError(409, 'state.conflict', 'Return to planning or fieldwork before adding procedures.');
    if (body.addition) {
      if (!await hasCapability(tx, actorId, 'ENGAGEMENT_READ', scope)) throw new UiError(403, 'access.denied');
      const count = await tx.auditWorkprogramProcedure.count({ where: { ...scope, adoptionId: adoption.id } });
      if (body.addition.adoptionId !== adoption.id || body.addition.procedureCount !== count || count >= 5000)
        throw new UiError(409, 'state.conflict', 'Review the current catalogue before adding a procedure.');
    }

    await requireWorkprogramCopy(tx, scope, adoption);
    if (source && actor) {
      if (actor.firmId !== scope.firmId) throw new UiError(403, 'access.denied');
      await verifyLibraryReference(tx, actor, source);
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
        libraryVersionId: source?.versionId, libraryRowId: source?.rowId,
        librarySection: source?.section, libraryPage: source?.page, libraryDigest: source?.digest,
        assertion: body.addition?.assertion,
        additionReason: body.addition?.reason,
        createdByUserId: actorId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId,
        action: 'AUDIT_WORKPROGRAM_ADHOC_ADDED',
        payload: {
          ...(source ? { libraryReference: source } : {}),
          procedureId: proc.id,
          procedureCode: proc.procedureCode,
          areaCode: proc.areaCode,
          duePhase: proc.duePhase,
        },
      },
    });

    if (source && actor) await requireStaffSession(tx, actor);
    return {
      ...(source ? { libraryReference: source } : {}),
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
