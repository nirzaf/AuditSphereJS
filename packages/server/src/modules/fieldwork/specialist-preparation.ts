import { randomUUID } from 'node:crypto';
import type { Prisma, SpecialistSchedule } from '../../generated/prisma/client.js';
import { hasCapability } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { accountingGeneration } from './period-acceptance.js';
import { conflict, denied, digest } from './period-journal.js';
import { lockPeriodWork, requireIntakeScope, type IntakeScope } from './period-ui.js';
import { specialistAmounts, specialistArea, specialistRequest } from './specialist-calculation.js';
import { canEditTrialBalance } from './trial-balance-state.js';

type Tx = Prisma.TransactionClient;
const date = (d: Date) => d.toISOString().slice(0, 10);
const stale = () => new UiError(409, 'revision.stale', 'The period or schedule revision changed. Refresh before review.');

async function authority(tx: Tx, actor: Actor, scope: IntakeScope) {
  await requireStaffSession(tx, actor);
  if (!await hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope) ||
    !await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', scope)) throw denied();
}

async function scoped(tx: Tx, actor: Actor, engagementId: string, writing = false) {
  if (!actor.staff) throw denied();
  const scope = await requireIntakeScope(tx, actor, engagementId, false);
  if (writing) await lockPeriodWork(tx, actor, scope);
  await authority(tx, actor, scope);
  return scope;
}

async function workspace(tx: Tx, scope: IntakeScope) {
  const { firmId, clientId, engagementId } = scope;
  const e = await tx.engagement.findFirst({ where: { id: engagementId, firmId, clientId },
    select: { name: true, serviceRoute: true, periodEnd: true, state: true, client: { select: { name: true, status: true } },
      holds: { where: { releasedAt: null }, take: 1, select: { id: true } } } });
  if (!e) throw denied();
  const frozen = e.holds.length > 0;
  const blockers = (status: string) => {
    const reasons = [];
    if (!canEditTrialBalance(e.state) || e.client.status === 'ARCHIVED') reasons.push('The engagement is not active.');
    if (!['DRAFT', 'ACTIVE'].includes(status)) reasons.push('The reporting period is closed.');
    if (frozen) reasons.push('The engagement file is frozen.');
    return { blockers: reasons, canPrepare: !reasons.length };
  };
  return { e, frozen, blockers };
}

export async function specialistContext(actor: Actor, engagementId: string) {
  const scope = await scoped(db, actor, engagementId);
  const { firmId, clientId } = scope;
  const { e, blockers } = await workspace(db, scope);
  const periods = await db.clientReportingPeriod.findMany({ where: { firmId, clientId },
    orderBy: [{ endDate: 'desc' }, { id: 'desc' }], take: 100 });
  const codes = new Map(periods.map(p => [p.id, p.periodCode]));
  const rows = await db.specialistSchedule.findMany({ where: { ...scope, periodId: { in: [...codes.keys()] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
    select: { id: true, periodId: true, area: true, revision: true, supersedesScheduleId: true,
      methodologyVersion: true, calculatedAmount: true, createdAt: true } });
  const reviews = await db.accountingEvidenceAction.findMany({ where: { ...scope, kind: 'SPECIALIST', action: 'REVIEW',
    evidenceId: { in: rows.map(r => r.id) } }, select: { evidenceId: true, decision: true } });
  const decisions = new Map(reviews.map(r => [r.evidenceId, r.decision]));
  await authority(db, actor, scope);
  return { engagementId, clientId, clientName: e.client.name,
    engagementName: e.serviceRoute && e.periodEnd ? e.serviceRoute + ' ' + date(e.periodEnd) : e.name,
    periods: periods.map(p => ({ id: p.id, code: p.periodCode, startDate: date(p.startDate), endDate: date(p.endDate),
      currency: p.currency, status: p.status, revision: Number(p.revision), ...blockers(p.status) })),
    schedules: rows.map(r => ({ ...r, periodCode: codes.get(r.periodId), status: decisions.get(r.id) ?? 'DRAFT',
      calculatedAmount: r.calculatedAmount.toFixed(6), createdAt: r.createdAt.toISOString() })) };
}

async function state(tx: Tx, actor: Actor, scope: IntakeScope, periodId: string, area: string) {
  const { firmId, clientId, engagementId } = scope;
  const { e, frozen, blockers } = await workspace(tx, scope);
  const p = await tx.clientReportingPeriod.findFirst({ where: { id: periodId, firmId, clientId } });
  if (!p) throw denied();
  const { inputGeneration } = await accountingGeneration(tx, scope);
  const current = await tx.specialistSchedule.findFirst({ where: { ...scope, periodId, area },
    orderBy: { revision: 'desc' }, select: { id: true, revision: true, createdAt: true } });
  const reviewBasis = digest({ firmId, actorId: actor.userId, epoch: actor.generation, engagementId, clientId,
    engagementState: e.state, clientStatus: e.client.status, periodId, code: p.periodCode, start: p.startDate,
    end: p.endDate, currency: p.currency, status: p.status, revision: p.revision, inputGeneration, frozen, area, current });
  return { engagementId, clientId, periodId, periodCode: p.periodCode, currency: p.currency, inputGeneration, area,
    currentScheduleId: current?.id ?? null, nextRevision: (current?.revision ?? 0) + 1, reviewBasis, ...blockers(p.status) };
}

export async function specialistState(actor: Actor, engagementId: string, periodId: string, area: unknown) {
  const parsed = specialistArea.safeParse(area);
  if (!parsed.success) throw denied();
  const scope = await scoped(db, actor, engagementId);
  const current = await state(db, actor, scope, periodId, parsed.data);
  await authority(db, actor, scope);
  return current;
}

function receipt(row: SpecialistSchedule) {
  const { receiptId, requestId, requestHash, id, actorId, reason, area, revision, supersedesScheduleId } = row;
  const createdAt = row.createdAt.toISOString();
  return { id: receiptId, requestId, requestHash, scheduleId: id, actorId, reason, createdAt,
    result: { scheduleId: id, area, revision, supersedesScheduleId, status: 'DRAFT', calculatedAmount: row.calculatedAmount.toFixed(6),
      managementAmount: row.managementAmount.toFixed(6), difference: row.difference.toFixed(6), actorId, createdAt } };
}

async function retained(tx: Tx, actor: Actor, scope: IntakeScope, requestId: string, requestHash: string) {
  const row = await tx.specialistSchedule.findUnique({ where: { firmId_actorId_requestId: {
    firmId: scope.firmId, actorId: actor.userId, requestId } } });
  if (!row) return null;
  if (row.engagementId !== scope.engagementId || row.clientId !== scope.clientId || row.requestHash !== requestHash) throw conflict();
  return receipt(row);
}

export async function specialistLookup(actor: Actor, engagementId: string, requestId: string, hash: unknown) {
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(requestId)) throw denied();
  const scope = await scoped(db, actor, engagementId);
  const saved = await retained(db, actor, scope, requestId, hash);
  await authority(db, actor, scope);
  return { found: !!saved, receipt: saved };
}

export async function prepareSpecialist(actor: Actor, engagementId: string, body: unknown, save: boolean) {
  const { fields, requestId, reviewBasis, supersedesScheduleId, reason, reviewed } = specialistRequest(body);
  if (save && !reviewed) throw new UiError(400, 'accounting.reconciliation-rejected', 'Preview and explicitly confirm the exact specialist schedule.');
  const { area, periodId, clientId, methodologyVersion } = fields;
  const actorId = actor.userId;
  return db.$transaction(async tx => {
    const scope = await scoped(tx, actor, engagementId, save);
    if (fields.engagementId !== engagementId || scope.clientId !== clientId) throw denied();
    const requestHash = digest({ ...scope, actorId, epoch: actor.generation, requestId, reviewBasis, fields, supersedesScheduleId, reason });
    if (save) {
      // The actor's request IDs span clients. The client row lock alone cannot serialize cross-client reuse.
      const key = `specialist:${actor.firmId}:${actorId}:${requestId}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS locked`;
      await authority(tx, actor, scope);
      const prior = await retained(tx, actor, scope, requestId, requestHash);
      if (prior) return { value: prior };
      await tx.$queryRaw`SELECT id FROM "ClientReportingPeriod" WHERE id = ${periodId}::uuid
        AND "firmId" = ${scope.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR SHARE`;
    }
    const before = await state(tx, actor, scope, periodId, area);
    if (!before.canPrepare || before.reviewBasis !== reviewBasis || before.currentScheduleId !== supersedesScheduleId) throw stale();
    const amounts = specialistAmounts(fields);
    const { nextRevision: revision, currency, inputGeneration } = before;
    if (!save) {
      if ((await state(tx, actor, scope, periodId, area)).reviewBasis !== reviewBasis) throw stale();
      await authority(tx, actor, scope);
      return { value: { engagementId, clientId, periodId, area, requestId, reviewBasis, requestHash,
        supersedesScheduleId, revision, currency, ...amounts, canProceed: true, blockers: [] } };
    }
    const id = randomUUID();
    const row = await tx.specialistSchedule.create({ data: { ...scope, id, periodId, area, revision, supersedesScheduleId,
      inputGeneration: BigInt(inputGeneration), methodologyVersion, fields, ...amounts, actorId, actorGeneration: actor.generation,
      receiptId: randomUUID(), requestId, requestHash, reviewBasis, reason } });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'SPECIALIST_SCHEDULE_PREPARED',
      payload: { id, periodId, area, revision, supersedesScheduleId, requestHash, reviewBasis } } });
    const after = await state(tx, actor, scope, periodId, area);
    if (!after.canPrepare || after.currentScheduleId !== id || after.inputGeneration !== inputGeneration) throw stale();
    await authority(tx, actor, scope);
    return { value: receipt(row) };
  }, { timeout: 20000 });
}
