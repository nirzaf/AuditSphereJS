import { planningCapability } from '../../platform/authorization.js';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { blocked, denied } from './period-journal.js';
import { lockPeriodWork, requireIntakeScope } from './period-ui.js';

type Scope = { firmId: string; clientId: string; engagementId: string };
type Stage = { id: string; status: string; currentResultRevision: bigint; workpaperSubmitted: boolean };

export async function procedureStages(tx: Prisma.TransactionClient, scope: Scope, ids: string[]) {
  if (!ids.length) return new Map<string, Stage>();
  const rows = await tx.$queryRaw<Stage[]>`
    SELECT id, status, "currentResultRevision", "workpaperSubmitted" FROM "CurrentAuditProcedure"
    WHERE "firmId" = ${scope.firmId}::uuid AND "clientId" = ${scope.clientId}::uuid
      AND "engagementId" = ${scope.engagementId}::uuid AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})
    ORDER BY id`;
  return new Map(rows.map(row => [row.id, row]));
}

export async function procedureWorkpaper(actor: StaffSessionActor, procedureId: string) {
  if (!actor.staff) throw denied();
  const procedure = await db.retainedAuditProcedure.findFirst({ where: { id: procedureId, firmId: actor.firmId } });
  if (!procedure) throw denied();
  const { firmId, clientId, engagementId, procedureCode } = procedure;
  const scope = { firmId, clientId, engagementId };
  if ((await requireIntakeScope(db, actor, engagementId, false)).clientId !== clientId) throw denied();
  return db.$transaction(async tx => {
    await lockPeriodWork(tx, actor, scope);
    if ((await requireIntakeScope(tx, actor, engagementId, true, 'workpaper')).clientId !== clientId) throw denied();
    const existing = await tx.$queryRaw<{ id: string; created: string | null }[]>`
      SELECT w.id, c.record->>'createdAt' AS created FROM "RetainedWorkpaper" w
      LEFT JOIN "RetainedWorkpaperContent" c ON c."workpaperId" = w.id
      WHERE w."procedureId" = ${procedureId}::uuid
      ORDER BY (c.record->>'createdAt')::timestamptz DESC NULLS FIRST, w.id LIMIT 1`;
    if (existing[0]) {
      if (!existing[0].created) throw blocked('The existing workpaper content is unavailable.');
      return { value: existing[0].id };
    }
    const definition = await tx.retainedProcedureDefinition.findUnique({ where: { procedureId } });
    if (!definition) throw blocked('The current controlled procedure definition is unavailable.');
    if (!['PLANNED', 'IN_PROGRESS', 'CHANGES_REQUIRED'].includes(procedure.status))
      throw blocked('The linked procedure is no longer open for preparation.');
    const { title, effectiveTitle, effectiveWording, policyGeneration, definitionRevision } = definition;
    const id = randomUUID();
    const record = { index: procedureCode, title: effectiveTitle, objective: 'Procedure ' + procedureCode + ': ' + effectiveTitle,
      templateVersion: procedureCode, procedure: effectiveWording, linkedProcedureTitle: title, revision: '1', status: 'WORKING',
      workPerformed: null, conclusion: null, createdAt: new Date().toISOString(), submittedAt: null, submissions: [],
      evidence: [], physicalEvidence: [] };
    await tx.retainedWorkpaper.create({ data: { id, procedureId, content: { create: { policyGeneration, record } } } });
    const stage = (await procedureStages(tx, scope, [procedureId])).get(procedureId);
    if (!stage) throw denied();
    await tx.auditEvent.create({ data: { engagementId, actorId: actor.userId, action: 'WORKPAPER_CREATED',
      payload: { workpaperId: id, procedureId, definitionRevision, from: procedure.status, to: stage.status } } });
    return { value: id };
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 });
}

// The planning page needs the current procedure-to-paper association, never a private draft.
export async function planningProcedures(actor: StaffSessionActor, engagementId: string) {
  if (!actor.staff) throw denied();
  return db.$transaction(async tx => {
    const scope = await requireIntakeScope(tx, actor, engagementId, false);
    await lockPeriodWork(tx, actor, scope);
    if (!await planningCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw denied();
    const write = await planningCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope);
    const finalize = await planningCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope);
    if (!write && !finalize) return { limitedFieldwork: true, engagementId, canManageFieldwork: false, procedures: [] };
    const rows = await tx.$queryRaw<{ id: string; sourceProcedureId: string; title: string; applicabilityStatus: string;
      status: string; riskId: string | null; workpaperId: string | null }[]>`
      SELECT p.id, p."procedureCode" AS "sourceProcedureId", d."effectiveTitle" AS title, d."applicabilityStatus",
             s.status, link."riskId", paper.id AS "workpaperId"
      FROM "RetainedAuditProcedure" p
      JOIN "RetainedProcedureDefinition" d ON d."procedureId" = p.id
      JOIN "CurrentAuditProcedure" s ON s.id = p.id
      LEFT JOIN LATERAL (
        SELECT l."riskId" FROM "ProcedureRiskLink" l WHERE l."procedureId" = p.id ORDER BY l.revision DESC LIMIT 1
      ) link ON true
      LEFT JOIN LATERAL (
        SELECT w.id FROM "RetainedWorkpaper" w LEFT JOIN "RetainedWorkpaperContent" c ON c."workpaperId" = w.id
        WHERE w."procedureId" = p.id ORDER BY (c.record->>'createdAt')::timestamptz DESC NULLS FIRST, w.id LIMIT 1
      ) paper ON true
      WHERE p."firmId" = ${scope.firmId}::uuid AND p."clientId" = ${scope.clientId}::uuid AND p."engagementId" = ${engagementId}::uuid
      ORDER BY p."procedureCode", p.id LIMIT 5001`;
    if (rows.length > 5000) throw blocked('Narrow the procedure register before planning.');
    await requireIntakeScope(tx, actor, engagementId, false);
    return { limitedFieldwork: true, engagementId, canManageFieldwork: write, procedures: rows };
  });
}

/** Select the latest decision before checking its risk. Detaching or moving a
 * procedure must not revive an older link to a significant risk. */
export async function applicableProcedureRiskIds(tx: Prisma.TransactionClient, scope: Scope) {
  const links = await tx.$queryRaw<{ riskId: string }[]>`
    SELECT DISTINCT link."riskId"
    FROM "RetainedAuditProcedure" p
    JOIN "RetainedProcedureDefinition" d ON d."procedureId" = p.id
    JOIN "CurrentAuditProcedure" s ON s.id = p.id
    JOIN LATERAL (
      SELECT l."riskId" FROM "ProcedureRiskLink" l WHERE l."procedureId" = p.id ORDER BY l.revision DESC LIMIT 1
    ) link ON true
    WHERE p."firmId" = ${scope.firmId}::uuid AND p."clientId" = ${scope.clientId}::uuid
      AND p."engagementId" = ${scope.engagementId}::uuid AND d."applicabilityStatus" = 'APPLICABLE'
      AND link."riskId" IS NOT NULL`;
  return new Set(links.map(row => row.riskId));
}

// Called under the planning engagement lock. Include link history in the review basis
// even when a subsequent unlink has restored the previous risk value.
export async function procedureRiskState(tx: Prisma.TransactionClient, scope: Scope, procedureId: string) {
  const stage = (await procedureStages(tx, scope, [procedureId])).get(procedureId);
  if (!stage) throw denied();
  const latest = await tx.procedureRiskLink.findFirst({ where: { procedureId }, orderBy: { revision: 'desc' } });
  return { revision: String(latest?.revision ?? 0), procedure: { procedureId, riskId: latest?.riskId ?? null,
    status: stage.status, resultRevision: String(stage.currentResultRevision) } };
}

export async function appendProcedureRisk(tx: Prisma.TransactionClient, scope: Scope, actorId: string,
  reviewed: Awaited<ReturnType<typeof procedureRiskState>>, riskId: string | null) {
  const { procedureId, riskId: previousRiskId, resultRevision } = reviewed.procedure;
  const revision = BigInt(reviewed.revision) + 1n;
  await tx.procedureRiskLink.create({ data: { procedureId, revision, actorId, riskId } });
  await tx.auditEvent.create({ data: { engagementId: scope.engagementId, actorId, action: 'PROCEDURE_RISK_LINK_CHANGED',
    payload: { procedureId, previousRiskId, riskId, resultRevision, revision: String(revision) } } });
  return { ...reviewed.procedure, riskId };
}
