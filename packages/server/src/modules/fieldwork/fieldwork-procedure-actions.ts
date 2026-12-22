import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability, type Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { requireAssemblyWindow } from './assembly-window.js';
import { UiError } from '../../platform/ui-errors.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const safeText = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine((v) => !/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v));
const isoDate = z.iso.date();
const nonNegDecimal6 = z.string().trim().regex(/^(0|[1-9][0-9]{0,12})(\.[0-9]{1,6})?$/);

const adHocWordingSchema = z.strictObject({
  wording: safeText(1, 4000),
});

const tailorProcedureSchema = z.strictObject({
  title: safeText(1, 500),
  customWording: safeText(1, 2000),
  rationale: safeText(1, 1000),
  expectedDefinitionRevision: z.number().int().min(1),
  commandId: uuid,
});

const linkEvidenceSchema = z.strictObject({
  uploadIntentId: uuid,
  note: safeText(1, 2000).nullable().optional(),
});

const subsequentMatchSchema = z.strictObject({
  matchedAmount: nonNegDecimal6,
  subsequentSourceReference: safeText(1, 500),
  subsequentDate: isoDate.nullable().optional(),
  evidenceReference: safeText(1, 500),
  unmatchedReason: safeText(1, 2000).nullable().optional(),
  expectedRevision: z.number().int().min(0),
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

async function assertEditableEngagement(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  engagementId: string,
  capability: 'FIELDWORK_WRITE' | 'LIFECYCLE_COMMAND',
) {
  await tx.$queryRaw`SELECT id FROM "Engagement" WHERE id = ${engagementId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  const engagement = await tx.engagement.findFirst({
    where: { id: engagementId, firmId: actor.firmId },
    select: {
      id: true,
      firmId: true,
      clientId: true,
      state: true,
      client: { select: { status: true } },
    },
  });
  if (!engagement) throw new UiError(404, 'not.found', 'Engagement not found');
  const scope: Scope = { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id };
  const member = await tx.membership.findFirst({
    where: { ...scope, userId: actor.userId, user: { active: true } },
    select: { userId: true },
  });
  if (!member || !await hasCapability(tx, actor.userId, capability, scope)) {
    throw new UiError(403, 'access.denied', 'Scoped fieldwork write authority is required');
  }
  if (engagement.client.status === 'ARCHIVED') {
    throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
  }
  if (engagement.state === 'ARCHIVED_READ_ONLY' || engagement.state === 'COMPLIANCE_COUNTDOWN') {
    throw new UiError(409, 'ENGAGEMENT_FROZEN', 'Archived or countdown engagements cannot be modified');
  }
  const holds = await tx.engagementHold.count({
    where: { firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id, releasedAt: null },
  });
  if (holds > 0) {
    throw new UiError(409, 'ENGAGEMENT_HELD', 'Resolve active engagement holds before editing fieldwork');
  }
  return { engagement, scope };
}

/**
 * Appends an ad-hoc procedure wording revision before workpaper creation or submission.
 * Supports both adopted workprogram ad-hoc procedures and retained ad-hoc procedures.
 */
export async function updateAdHocProcedureWording(
  actor: StaffSessionActor,
  engagementId: string,
  procedureId: string,
  input: unknown,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  const engId = parseOrThrow(uuid, engagementId);
  const procId = parseOrThrow(uuid, procedureId);
  const body = parseOrThrow(adHocWordingSchema, input);

  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const { engagement, scope } = await assertEditableEngagement(tx, actor, engId, 'FIELDWORK_WRITE');

    await requireAssemblyWindow(tx, scope, engagement.state);
    const wpProc = await tx.auditWorkprogramProcedure.findFirst({
      where: { id: procId, firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
      include: { events: { orderBy: { revision: 'desc' }, take: 1 } },
    });
    if (wpProc) {
      if (!wpProc.isAdHoc || !wpProc.procedureCode.startsWith('ADHOC-')) {
        throw new UiError(409, 'state.conflict', 'Only ad-hoc procedures may be edited via the ad-hoc wording route');
      }
      const latestEvent = wpProc.events[0] ?? null;
      if (latestEvent && !['OPEN', 'PLANNED'].includes(latestEvent.status)) {
        throw new UiError(409, 'state.conflict', 'Ad-hoc wording can only be edited while the procedure is planned/open');
      }
      const latestTailoring = await tx.auditProcedureTailoring.findFirst({
        where: { engagementId: engagement.id, procedureId: wpProc.id },
        orderBy: { definitionRevision: 'desc' },
      });
      const nextRevision = (latestTailoring?.definitionRevision ?? 1) + 1;
      const previousWording = latestTailoring?.customWording ?? wpProc.title;
      const tailoring = await tx.auditProcedureTailoring.create({
        data: {
          id: randomUUID(),
          firmId: engagement.firmId,
          clientId: engagement.clientId,
          engagementId: engagement.id,
          procedureId: wpProc.id,
          sourceType: 'AD_HOC',
          commandId: randomUUID(),
          definitionRevision: nextRevision,
          title: wpProc.title,
          previousWording,
          customWording: body.wording,
          rationale: 'Ad-hoc procedure wording revision',
          actorUserId: actor.userId,
        },
      });
      await tx.auditEvent.create({
        data: {
          engagementId: engagement.id,
          actorId: actor.userId,
          action: 'AUDIT_ADHOC_PROCEDURE_REWORDED',
          payload: {
            procedureId: wpProc.id,
            sourceProcedureId: wpProc.procedureCode,
            definitionRevision: tailoring.definitionRevision,
          },
        },
      });
      return {
        value: {
          procedureId: wpProc.id,
          sourceProcedureId: wpProc.procedureCode,
          definitionRevision: tailoring.definitionRevision,
          wording: tailoring.customWording,
          recordedAt: tailoring.createdAt.toISOString(),
        },
      };
    }

    const retained = await tx.retainedAuditProcedure.findFirst({
      where: { id: procId, firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id },
      include: { definition: true, papers: { take: 1, select: { id: true } } },
    });
    if (!retained) throw new UiError(404, 'not.found', 'Ad-hoc procedure not found');
    if (!retained.procedureCode.startsWith('ADHOC-')) {
      throw new UiError(409, 'state.conflict', 'Only ad-hoc procedures may be edited via the ad-hoc wording route');
    }
    if (retained.status !== 'PLANNED' || retained.papers.length > 0) {
      throw new UiError(409, 'state.conflict', 'Ad-hoc wording cannot be edited once a workpaper or execution exists');
    }
    const latestTailoring = await tx.auditProcedureTailoring.findFirst({
      where: { engagementId: engagement.id, procedureId: retained.id },
      orderBy: { definitionRevision: 'desc' },
    });
    const baseRev = retained.definition?.definitionRevision ?? 1;
    const nextRevision = Math.max(baseRev, latestTailoring?.definitionRevision ?? 1) + 1;
    const previousWording = latestTailoring?.customWording ?? retained.definition?.effectiveWording ?? retained.procedureCode;
    const title = latestTailoring?.title ?? retained.definition?.effectiveTitle ?? retained.procedureCode;
    const tailoring = await tx.auditProcedureTailoring.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        procedureId: retained.id,
        sourceType: 'AD_HOC',
        commandId: randomUUID(),
        definitionRevision: nextRevision,
        title,
        previousWording,
        customWording: body.wording,
        rationale: 'Ad-hoc procedure wording revision',
        actorUserId: actor.userId,
      },
    });
    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId: actor.userId,
        action: 'AUDIT_ADHOC_PROCEDURE_REWORDED',
        payload: {
          procedureId: retained.id,
          sourceProcedureId: retained.procedureCode,
          definitionRevision: tailoring.definitionRevision,
        },
      },
    });
    return {
      value: {
        procedureId: retained.id,
        sourceProcedureId: retained.procedureCode,
        definitionRevision: tailoring.definitionRevision,
        wording: tailoring.customWording,
        recordedAt: tailoring.createdAt.toISOString(),
      },
    };
  });
}

async function resolveProcedureScope(
  tx: Prisma.TransactionClient,
  firmId: string,
  procedureId: string,
): Promise<
  | { kind: 'WORKPROGRAM'; engagementId: string; code: string; baseRevision: number; baseTitle: string; baseWording: string }
  | { kind: 'RETAINED'; engagementId: string; code: string; baseRevision: number; baseTitle: string; baseWording: string }
  | null
> {
  const wp = await tx.auditWorkprogramProcedure.findFirst({
    where: { id: procedureId, firmId },
    select: { id: true, engagementId: true, procedureCode: true, title: true },
  });
  if (wp) {
    return {
      kind: 'WORKPROGRAM',
      engagementId: wp.engagementId,
      code: wp.procedureCode,
      baseRevision: 1,
      baseTitle: wp.title,
      baseWording: wp.title,
    };
  }
  const retained = await tx.retainedAuditProcedure.findFirst({
    where: { id: procedureId, firmId },
    include: { definition: true },
  });
  if (retained) {
    return {
      kind: 'RETAINED',
      engagementId: retained.engagementId,
      code: retained.procedureCode,
      baseRevision: retained.definition?.definitionRevision ?? 1,
      baseTitle: retained.definition?.effectiveTitle ?? retained.procedureCode,
      baseWording: retained.definition?.effectiveWording ?? retained.procedureCode,
    };
  }
  return null;
}

/**
 * Appends a controlled effective-wording tailoring revision while preserving original source text.
 * Idempotent on (firmId, actorUserId, commandId); returns `generation.stale` on revision drift.
 */
export async function tailorAuditProcedure(
  actor: StaffSessionActor,
  procedureId: string,
  input: unknown,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  const procId = parseOrThrow(uuid, procedureId);
  const body = parseOrThrow(tailorProcedureSchema, input);

  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const resolved = await resolveProcedureScope(tx, actor.firmId, procId);
    if (!resolved) throw new UiError(404, 'not.found', 'Audit procedure not found');

    const { engagement, scope } = await assertEditableEngagement(tx, actor, resolved.engagementId, 'FIELDWORK_WRITE');

    const prior = await tx.auditProcedureTailoring.findUnique({
      where: {
        firmId_actorUserId_commandId: {
          firmId: engagement.firmId,
          actorUserId: actor.userId,
          commandId: body.commandId,
        },
      },
    });
    if (prior) {
      if (
        prior.procedureId !== procId ||
        prior.engagementId !== engagement.id ||
        prior.definitionRevision !== body.expectedDefinitionRevision + 1 ||
        prior.title !== body.title ||
        prior.customWording !== body.customWording ||
        prior.rationale !== body.rationale
      ) {
        throw new UiError(409, 'state.conflict', 'Command ID was already used for a different tailoring payload');
      }
      return {
        value: {
          tailoringId: prior.id,
          procedureId: prior.procedureId,
          sourceProcedureId: resolved.code,
          definitionRevision: prior.definitionRevision,
          title: prior.title,
          effectiveWording: prior.customWording,
          rationale: prior.rationale,
          commandId: prior.commandId,
          recordedAt: prior.createdAt.toISOString(),
        },
      };
    }

    await requireAssemblyWindow(tx, scope, engagement.state);
    const latest = await tx.auditProcedureTailoring.findFirst({
      where: { engagementId: engagement.id, procedureId: procId },
      orderBy: { definitionRevision: 'desc' },
    });
    const currentRevision = latest?.definitionRevision ?? resolved.baseRevision;
    if (body.expectedDefinitionRevision !== currentRevision) {
      throw new UiError(409, 'generation.stale', `Expected definition revision ${currentRevision}, received ${body.expectedDefinitionRevision}`);
    }

    const nextRevision = currentRevision + 1;
    const created = await tx.auditProcedureTailoring.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        procedureId: procId,
        sourceType: resolved.kind,
        commandId: body.commandId,
        definitionRevision: nextRevision,
        title: body.title,
        previousWording: latest?.customWording ?? resolved.baseWording,
        customWording: body.customWording,
        rationale: body.rationale,
        actorUserId: actor.userId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId: actor.userId,
        action: 'AUDIT_PROCEDURE_TAILORED',
        payload: {
          tailoringId: created.id,
          procedureId: procId,
          sourceProcedureId: resolved.code,
          definitionRevision: created.definitionRevision,
          commandId: created.commandId,
        },
      },
    });

    return {
      value: {
        tailoringId: created.id,
        procedureId: created.procedureId,
        sourceProcedureId: resolved.code,
        definitionRevision: created.definitionRevision,
        title: created.title,
        effectiveWording: created.customWording,
        rationale: created.rationale,
        commandId: created.commandId,
        recordedAt: created.createdAt.toISOString(),
      },
    };
  });
}

/**
 * Links an immutable received/finalized engagement upload session as evidence on a procedure.
 */
export async function linkProcedureEvidence(
  actor: StaffSessionActor,
  procedureId: string,
  input: unknown,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  const procId = parseOrThrow(uuid, procedureId);
  const body = parseOrThrow(linkEvidenceSchema, input);

  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);
    const resolved = await resolveProcedureScope(tx, actor.firmId, procId);
    if (!resolved) throw new UiError(404, 'not.found', 'Audit procedure not found');

    const { engagement, scope } = await assertEditableEngagement(tx, actor, resolved.engagementId, 'FIELDWORK_WRITE');

    await requireAssemblyWindow(tx, scope, engagement.state);
    const upload = await tx.documentUploadSession.findFirst({
      where: {
        id: body.uploadIntentId,
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
      },
      include: {
        documentVersion: { select: { id: true, sha256: true } },
      },
    });
    if (!upload) {
      throw new UiError(404, 'not.found', 'Scoped upload session not found for this engagement');
    }
    const contentSha256 = upload.documentVersion?.sha256 ?? upload.actualSha256;
    if (!contentSha256 || !/^[a-f0-9]{64}$/i.test(contentSha256) || !['STORED', 'FINALIZED'].includes(upload.status)) {
      throw new UiError(409, 'state.conflict', 'Upload session must have verified received bytes before linking as evidence');
    }

    const existing = await tx.auditProcedureEvidence.findUnique({
      where: {
        engagementId_procedureId_uploadSessionId: {
          engagementId: engagement.id,
          procedureId: procId,
          uploadSessionId: upload.id,
        },
      },
    });
    if (existing) {
      throw new UiError(409, 'state.conflict', 'This upload is already linked to the selected procedure');
    }

    const link = await tx.auditProcedureEvidence.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        procedureId: procId,
        uploadSessionId: upload.id,
        documentId: upload.documentId,
        documentVersionId: upload.documentVersionId,
        fileName: upload.originalFilename.slice(0, 255),
        contentSha256: contentSha256.toLowerCase(),
        note: body.note ?? null,
        linkedByUserId: actor.userId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId: actor.userId,
        action: 'AUDIT_PROCEDURE_EVIDENCE_LINKED',
        payload: {
          linkId: link.id,
          procedureId: procId,
          uploadIntentId: upload.id,
          contentSha256: link.contentSha256,
        },
      },
    });

    return {
      value: {
        linkId: link.id,
        procedureId: procId,
        uploadIntentId: link.uploadSessionId,
        fileName: link.fileName,
        contentSha256: link.contentSha256,
        note: link.note,
        linkedAt: link.linkedAt.toISOString(),
      },
    };
  });
}

/**
 * Records an append-only subsequent-match settlement testing revision for a sampled TB item.
 * Computes exact settlement status using Decimal6 arithmetic and enforces optimistic revision concurrency.
 */
export async function recordSelectionItemSubsequentMatch(
  actor: StaffSessionActor,
  selectionItemId: string,
  input: unknown,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  const itemId = parseOrThrow(uuid, selectionItemId);
  const body = parseOrThrow(subsequentMatchSchema, input);

  return db.$transaction(async (tx) => {
    await requireStaffSession(tx, actor);

    const item = await tx.nativeTbSampleItem.findFirst({
      where: { id: itemId, firmId: actor.firmId },
      select: {
        id: true,
        firmId: true,
        clientId: true,
        engagementId: true,
        selectionId: true,
        stableRowId: true,
        signedAmount: true,
        currency: true,
      },
    });
    if (!item) throw new UiError(404, 'not.found', 'Selection item not found');

    const { engagement, scope } = await assertEditableEngagement(tx, actor, item.engagementId, 'FIELDWORK_WRITE');
    if (engagement.clientId !== item.clientId) throw new UiError(403, 'access.denied');

    await requireAssemblyWindow(tx, scope, engagement.state);
    const latest = await tx.auditSelectionSubsequentMatch.findFirst({
      where: { engagementId: engagement.id, selectionItemId: item.id },
      orderBy: { revision: 'desc' },
      select: { revision: true },
    });
    const currentRevision = latest?.revision ?? 0;
    if (body.expectedRevision !== currentRevision) {
      throw new UiError(409, 'state.conflict', `Expected subsequent-match revision ${currentRevision}, received ${body.expectedRevision}`);
    }

    const matched = Decimal6.from(body.matchedAmount);
    const targetAbs = Decimal6.from(item.signedAmount.toString()).abs();
    let subsequentState: 'UNMATCHED' | 'PARTIALLY_MATCHED' | 'MATCHED';
    if (matched.compare(Decimal6.zero()) === 0) {
      subsequentState = 'UNMATCHED';
    } else if (matched.compare(targetAbs) >= 0) {
      subsequentState = 'MATCHED';
    } else {
      subsequentState = 'PARTIALLY_MATCHED';
    }

    const nextRevision = currentRevision + 1;
    const saved = await tx.auditSelectionSubsequentMatch.create({
      data: {
        id: randomUUID(),
        firmId: engagement.firmId,
        clientId: engagement.clientId,
        engagementId: engagement.id,
        selectionId: item.selectionId,
        selectionItemId: item.id,
        revision: nextRevision,
        matchedAmount: new Prisma.Decimal(matched.toFixed()),
        subsequentState,
        subsequentSourceReference: body.subsequentSourceReference,
        subsequentDate: body.subsequentDate ? new Date(`${body.subsequentDate}T00:00:00.000Z`) : null,
        evidenceReference: body.evidenceReference,
        unmatchedReason: body.unmatchedReason ?? null,
        recordedByUserId: actor.userId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: engagement.id,
        actorId: actor.userId,
        action: 'AUDIT_SELECTION_SUBSEQUENT_MATCH_RECORDED',
        payload: {
          subsequentMatchId: saved.id,
          selectionId: item.selectionId,
          selectionItemId: item.id,
          revision: saved.revision,
          subsequentState: saved.subsequentState,
          matchedAmount: matched.toFixed(),
        },
      },
    });

    return {
      value: {
        subsequentMatchId: saved.id,
        selectionId: saved.selectionId,
        selectionItemId: saved.selectionItemId,
        stableRowId: item.stableRowId,
        subsequentState: saved.subsequentState,
        matchedAmount: matched.toFixed(),
        subsequentRevision: saved.revision,
        subsequentDate: saved.subsequentDate ? saved.subsequentDate.toISOString().slice(0, 10) : null,
        subsequentSourceReference: saved.subsequentSourceReference,
        evidenceReference: saved.evidenceReference,
        unmatchedReason: saved.unmatchedReason,
        recordedAt: saved.recordedAt.toISOString(),
      },
    };
  });
}
