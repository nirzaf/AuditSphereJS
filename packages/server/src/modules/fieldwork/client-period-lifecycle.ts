import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { clientAcceptanceAuthority, readableUiScope, uiDate } from '../../platform/ui-scope.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha = z.string().trim().toLowerCase().regex(/^[a-f0-9]{64}$/);
const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const revisionSchema = z
  .union([z.string().trim().regex(/^[1-9]\d{0,18}$/), z.number().int().positive()])
  .transform((value) => BigInt(value));

const periodTransitionSchema = z.strictObject({
  expectedRevision: revisionSchema,
  reason: z.string().trim().min(10).max(2000).refine((s) => !s.includes('\0')),
  requestKey: uuid,
});

const decimalFieldSchema = z.union([z.string().trim().min(1).max(32), z.number().finite()]);

const rollforwardBodySchema = z.strictObject({
  priorPeriodId: uuid,
  revision: revisionSchema,
  code: z.string().trim().min(1).max(50).refine((s) => !s.includes('\0')),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  basis: z.string().trim().min(1).max(50).refine((s) => !s.includes('\0')),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  sourceHash: sha,
  priorClosing: decimalFieldSchema,
  currentOpening: decimalFieldSchema,
  evidence: z.string().trim().min(1).max(2000).refine((s) => !s.includes('\0')),
  sourcePackageId: uuid.nullable().optional(),
  reviewed: z.literal(true),
});

function parseUtcDate(raw: string): Date {
  if (raw.startsWith('0000')) throw new UiError(400, 'request.invalid', 'Provide a valid ISO calendar date.');
  const value = new Date(raw + 'T00:00:00Z');
  if (Number.isNaN(value.getTime()) || uiDate(value) !== raw) {
    throw new UiError(400, 'request.invalid', 'Provide a valid ISO calendar date.');
  }
  return value;
}

function parseDecimal6(raw: string | number): Decimal6 {
  try {
    return Decimal6.from(typeof raw === 'number' ? raw.toString() : raw);
  } catch {
    throw new UiError(400, 'request.invalid', 'Provide valid six-decimal closing and opening amounts.');
  }
}

function denied() {
  return new UiError(403, 'scope.denied', 'Access denied.');
}

async function authorizePeriodScope(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  clientId: string,
  requireApprover: boolean,
) {
  if (!actor.staff) throw denied();
  const at = new Date();
  const [hasAuthority, scope, user] = await Promise.all([
    clientAcceptanceAuthority(actor, 'NATIVE_PERIOD_MANAGE', clientId, at, tx),
    readableUiScope(actor, 'NATIVE_PERIOD_MANAGE', at, clientId, tx),
    tx.user.findUnique({ where: { id: actor.userId }, select: { active: true, role: true } }),
  ]);
  if (!hasAuthority || !scope || !user?.active) throw denied();
  if (requireApprover && (user.role !== 'APPROVER' || !scope.engagements.some((e) => e.membershipRole === 'APPROVER'))) {
    throw denied();
  }
}

/** What this person may do with the period now, and what was done before. The commands decide again. */
export async function periodLifecycle(tx: Prisma.TransactionClient, actor: StaffSessionActor, clientId: string, period: { id: string; status: string }) {
  const may = async (partner: boolean) => {
    try { await authorizePeriodScope(tx, actor, clientId, partner); return true; }
    catch (error) { if (error instanceof UiError && error.getStatus() === 403) return false; throw error; }
  };
  const partner = await may(true), manages = partner || await may(false);
  const events = await tx.clientReportingPeriodEvent.findMany({ where: { firmId: actor.firmId, clientId, periodId: period.id },
    orderBy: [{ toRevision: 'desc' }], take: 50, select: { id: true, action: true, reason: true, occurredAt: true, actorUserId: true } });
  const people = new Map((await tx.user.findMany({ where: { id: { in: events.map(event => event.actorUserId) } }, select: { id: true, displayName: true } }))
    .map(user => [user.id, user.displayName]));
  return {
    canActivate: manages && period.status === 'DRAFT', canClose: partner && period.status === 'ACTIVE', canReopen: partner && period.status === 'CLOSED',
    events: events.map(({ actorUserId, occurredAt, ...event }) => ({ ...event, occurredAt: occurredAt.toISOString(), by: people.get(actorUserId) ?? 'Staff member' })),
  };
}

function formatEventReceipt(ev: {
  id: string;
  periodId: string;
  action: string;
  fromStatus: string;
  toStatus: string;
  fromRevision: bigint;
  toRevision: bigint;
  evidenceDigest: string | null;
  occurredAt: Date;
}) {
  return {
    eventId: ev.id,
    periodId: ev.periodId,
    action: ev.action,
    fromStatus: ev.fromStatus,
    toStatus: ev.toStatus,
    fromRevision: ev.fromRevision.toString(),
    toRevision: ev.toRevision.toString(),
    evidenceDigest: ev.evidenceDigest,
    occurredAt: ev.occurredAt.toISOString(),
  };
}

/**
 * Activate a DRAFT external reporting period (`DRAFT -> ACTIVE`) once an accepted
 * trial-balance/source decision exists for that period.
 */
export async function activateReportingPeriod(
  actor: StaffSessionActor,
  clientId: string,
  periodId: string,
  body: unknown,
) {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(periodId).success) {
    throw new UiError(400, 'request.invalid', 'Provide valid client and period identifiers.');
  }
  const parsed = periodTransitionSchema.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Provide expectedRevision, reason (min 10 chars), and requestKey.');
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    const lockedClients = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE
    `;
    if (!lockedClients.length) throw denied();
    await authorizePeriodScope(tx, actor, clientId, false);

    await tx.$queryRaw`
      SELECT id FROM "ClientReportingPeriod" WHERE id = ${periodId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE
    `;
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: periodId, firmId: actor.firmId, clientId },
    });
    if (!period) throw denied();

    const replay = await tx.clientReportingPeriodEvent.findUnique({
      where: { periodId_requestKey: { periodId, requestKey: input.requestKey } },
    });
    if (replay) {
      if (replay.action !== 'ACTIVATE' || replay.actorUserId !== actor.userId ||
          replay.fromRevision !== input.expectedRevision || replay.reason !== input.reason) {
        throw new UiError(409, 'idempotency.conflict', 'Idempotency key reused for period activation.');
      }
      return formatEventReceipt(replay);
    }

    if (lockedClients[0]!.status === 'ARCHIVED') {
      throw new UiError(409, 'gate.blocked', 'An active client record is required to activate a reporting period.');
    }
    if (period.revision !== input.expectedRevision) {
      throw new UiError(409, 'generation.stale', 'Reporting period changed; refresh before activating.');
    }
    if (period.status !== 'DRAFT') {
      throw new UiError(409, 'gate.blocked', `Only a DRAFT reporting period can be activated (current: ${period.status}).`);
    }

    const acceptedSources = await tx.periodSourceDecision.findMany({
      where: { firmId: actor.firmId, clientId, periodId },
      orderBy: { generation: 'asc' },
      select: { id: true, sourceIdentityHash: true, generation: true },
    });
    if (acceptedSources.length === 0) {
      throw new UiError(409, 'gate.blocked', 'An independently accepted trial balance source decision is required before activating the reporting period.');
    }

    const evidenceDigest = sha256Hex(JSON.stringify({
      action: 'ACTIVATE',
      periodId: period.id,
      fromRevision: period.revision.toString(),
      acceptedSourceIds: acceptedSources.map((s) => s.id),
    }));

    const toRevision = period.revision + 1n;
    const updated = await tx.clientReportingPeriod.updateMany({
      where: { id: period.id, firmId: actor.firmId, clientId, status: 'DRAFT', revision: period.revision },
      data: { status: 'ACTIVE', revision: toRevision },
    });
    if (updated.count !== 1) throw new UiError(409, 'generation.stale', 'Reporting period changed concurrently.');

    const event = await tx.clientReportingPeriodEvent.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId,
        periodId: period.id,
        action: 'ACTIVATE',
        fromStatus: 'DRAFT',
        toStatus: 'ACTIVE',
        fromRevision: period.revision,
        toRevision,
        actorUserId: actor.userId,
        reason: input.reason,
        evidenceDigest,
        requestKey: input.requestKey,
        occurredAt: new Date(),
      },
    });
    await tx.securityEvent.create({
      data: {
        actorId: actor.userId,
        action: 'accounting.period.activated',
        detail: { firmId: actor.firmId, clientId, periodId: period.id, toRevision: toRevision.toString(), evidenceDigest },
      },
    });

    return formatEventReceipt(event);
  });
}

/**
 * Authoritatively close an ACTIVE reporting period (`ACTIVE -> CLOSED`), requiring
 * Partner (`APPROVER`) authority, zero active engagement holds, accepted source
 * decision, and no retained generic reconciliations without an independent control source.
 */
export async function closeReportingPeriod(
  actor: StaffSessionActor,
  clientId: string,
  periodId: string,
  body: unknown,
) {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(periodId).success) {
    throw new UiError(400, 'request.invalid', 'Provide valid client and period identifiers.');
  }
  const parsed = periodTransitionSchema.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Provide expectedRevision, reason (min 10 chars), and requestKey.');
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    const lockedClients = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE
    `;
    if (!lockedClients.length) throw denied();
    await authorizePeriodScope(tx, actor, clientId, true);

    await tx.$queryRaw`
      SELECT id FROM "ClientReportingPeriod" WHERE id = ${periodId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE
    `;
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: periodId, firmId: actor.firmId, clientId },
    });
    if (!period) throw denied();

    const replay = await tx.clientReportingPeriodEvent.findUnique({
      where: { periodId_requestKey: { periodId, requestKey: input.requestKey } },
    });
    if (replay) {
      if (replay.action !== 'CLOSE' || replay.actorUserId !== actor.userId ||
          replay.fromRevision !== input.expectedRevision || replay.reason !== input.reason) {
        throw new UiError(409, 'idempotency.conflict', 'Idempotency key reused for period close.');
      }
      return formatEventReceipt(replay);
    }

    if (lockedClients[0]!.status === 'ARCHIVED') {
      throw new UiError(409, 'gate.blocked', 'An active client record is required before closing a reporting period.');
    }
    if (period.revision !== input.expectedRevision) {
      throw new UiError(409, 'generation.stale', 'Reporting period changed; refresh before closing.');
    }
    if (period.status !== 'ACTIVE') {
      throw new UiError(409, 'gate.blocked', `Only an ACTIVE reporting period can be closed (current: ${period.status}).`);
    }

    const [activeHolds, acceptedSources, retainedReconciliations] = await Promise.all([
      tx.engagementHold.count({ where: { firmId: actor.firmId, clientId, releasedAt: null } }),
      tx.periodSourceDecision.findMany({
        where: { firmId: actor.firmId, clientId, periodId },
        orderBy: { generation: 'asc' },
        select: { id: true, sourceIdentityHash: true },
      }),
      tx.retainedReconciliation.groupBy({
        by: ['status'],
        where: { firmId: actor.firmId, clientId, periodId },
      }),
    ]);

    if (activeHolds > 0) {
      throw new UiError(409, 'gate.blocked', 'Resolve active engagement holds before closing the reporting period.');
    }
    if (acceptedSources.length === 0) {
      throw new UiError(409, 'gate.blocked', 'An independently accepted source decision is required before closing the reporting period.');
    }
    if (retainedReconciliations.some(({ status }) => status !== 'APPROVED')) {
      throw new UiError(409, 'gate.blocked', 'Approve all retained reconciliations for this reporting period before closing.');
    }
    if (retainedReconciliations.length) {
      // A retained generic approval still has no independent control population.
      throw new UiError(409, 'gate.blocked',
        'An approved generic reconciliation has no retained identity for a distinct independent control source; current period close is blocked.');
    }

    const evidenceDigest = sha256Hex(JSON.stringify({
      action: 'CLOSE',
      periodId: period.id,
      periodCode: period.periodCode,
      basis: period.basis,
      currency: period.currency,
      fromRevision: period.revision.toString(),
      acceptedSourceIds: acceptedSources.map((s) => s.id),
    }));

    const toRevision = period.revision + 1n;
    const updated = await tx.clientReportingPeriod.updateMany({
      where: { id: period.id, firmId: actor.firmId, clientId, status: 'ACTIVE', revision: period.revision },
      data: { status: 'CLOSED', revision: toRevision },
    });
    if (updated.count !== 1) throw new UiError(409, 'generation.stale', 'Reporting period changed concurrently.');

    const event = await tx.clientReportingPeriodEvent.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId,
        periodId: period.id,
        action: 'CLOSE',
        fromStatus: 'ACTIVE',
        toStatus: 'CLOSED',
        fromRevision: period.revision,
        toRevision,
        actorUserId: actor.userId,
        reason: input.reason,
        evidenceDigest,
        requestKey: input.requestKey,
        occurredAt: new Date(),
      },
    });
    await tx.securityEvent.create({
      data: {
        actorId: actor.userId,
        action: 'accounting.period.closed',
        detail: { firmId: actor.firmId, clientId, periodId: period.id, toRevision: toRevision.toString(), evidenceDigest },
      },
    });

    return formatEventReceipt(event);
  });
}

/**
 * Reopen a CLOSED reporting period (`CLOSED -> ACTIVE`) with an explicit Partner
 * reason, refusing if a successor period has already moved past DRAFT.
 */
export async function reopenReportingPeriod(
  actor: StaffSessionActor,
  clientId: string,
  periodId: string,
  body: unknown,
) {
  if (!uuid.safeParse(clientId).success || !uuid.safeParse(periodId).success) {
    throw new UiError(400, 'request.invalid', 'Provide valid client and period identifiers.');
  }
  const parsed = periodTransitionSchema.safeParse(body);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Provide expectedRevision, reason (min 10 chars), and requestKey.');
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    const lockedClients = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE
    `;
    if (!lockedClients.length) throw denied();
    await authorizePeriodScope(tx, actor, clientId, true);

    await tx.$queryRaw`
      SELECT id FROM "ClientReportingPeriod" WHERE id = ${periodId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE
    `;
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: periodId, firmId: actor.firmId, clientId },
    });
    if (!period) throw denied();

    const replay = await tx.clientReportingPeriodEvent.findUnique({
      where: { periodId_requestKey: { periodId, requestKey: input.requestKey } },
    });
    if (replay) {
      if (replay.action !== 'REOPEN' || replay.actorUserId !== actor.userId ||
          replay.fromRevision !== input.expectedRevision || replay.reason !== input.reason) {
        throw new UiError(409, 'idempotency.conflict', 'Idempotency key reused for period reopen.');
      }
      return formatEventReceipt(replay);
    }

    if (period.revision !== input.expectedRevision) {
      throw new UiError(409, 'generation.stale', 'Reporting period changed; refresh before reopening.');
    }
    if (period.status !== 'CLOSED') {
      throw new UiError(409, 'gate.blocked', `Only a CLOSED reporting period can be reopened (current: ${period.status}).`);
    }

    const activeSuccessor = await tx.clientReportingPeriod.count({
      where: { firmId: actor.firmId, clientId, priorPeriodId: period.id, status: { not: 'DRAFT' } },
    });
    if (activeSuccessor > 0) {
      throw new UiError(409, 'gate.blocked', 'Cannot reopen a period after a successor period has been activated or closed.');
    }

    const toRevision = period.revision + 1n;
    const updated = await tx.clientReportingPeriod.updateMany({
      where: { id: period.id, firmId: actor.firmId, clientId, status: 'CLOSED', revision: period.revision },
      data: { status: 'ACTIVE', revision: toRevision },
    });
    if (updated.count !== 1) throw new UiError(409, 'generation.stale', 'Reporting period changed concurrently.');

    const event = await tx.clientReportingPeriodEvent.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId,
        periodId: period.id,
        action: 'REOPEN',
        fromStatus: 'CLOSED',
        toStatus: 'ACTIVE',
        fromRevision: period.revision,
        toRevision,
        actorUserId: actor.userId,
        reason: input.reason,
        evidenceDigest: null,
        requestKey: input.requestKey,
        occurredAt: new Date(),
      },
    });
    await tx.securityEvent.create({
      data: {
        actorId: actor.userId,
        action: 'accounting.period.reopened',
        detail: { firmId: actor.firmId, clientId, periodId: period.id, toRevision: toRevision.toString() },
      },
    });

    return formatEventReceipt(event);
  });
}

/**
 * Roll forward a CLOSED reporting period to a new DRAFT successor period
 * (`POST /api/ui/accounting/clients/:id/rollforward`), preserving any closing-to-opening
 * residual explicitly on an immutable roll-forward receipt for independent opening review.
 */
export async function rollforwardReportingPeriod(
  actor: StaffSessionActor,
  clientId: string,
  body: unknown,
) {
  if (!uuid.safeParse(clientId).success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid client identifier.');
  }
  const parsed = rollforwardBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a complete reviewed roll-forward payload.');
  }
  const input = parsed.data;
  const startDate = parseUtcDate(input.start);
  const endDate = parseUtcDate(input.end);
  if (startDate > endDate) {
    throw new UiError(400, 'mapping.invalid', 'Successor period start date must not follow end date.');
  }
  const priorClosing = parseDecimal6(input.priorClosing);
  const currentOpening = parseDecimal6(input.currentOpening);
  const residual = currentOpening.subtract(priorClosing);
  const openingStatus = residual.isZero() ? 'RECONCILED' : 'UNEXPLAINED';

  return db.$transaction(async (tx) => {
    await lockStaffSession(tx, actor);
    const lockedClients = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE
    `;
    if (!lockedClients.length) throw denied();
    await authorizePeriodScope(tx, actor, clientId, false);
    if (lockedClients[0]!.status === 'ARCHIVED') {
      throw new UiError(409, 'gate.blocked', 'An active client record is required to roll forward a period.');
    }
    if (await tx.accountingProfileRevision.count({ where: { firmId: actor.firmId, clientId, sourceMode: 'NATIVE_BOOKKEEPING' } })) {
      throw new UiError(400, 'gate.blocked', 'External period roll-forward is unavailable on a native bookkeeping profile.');
    }

    await tx.$queryRaw`
      SELECT id FROM "ClientReportingPeriod" WHERE id = ${input.priorPeriodId}::uuid AND "firmId" = ${actor.firmId}::uuid AND "clientId" = ${clientId}::uuid FOR UPDATE
    `;
    const prior = await tx.clientReportingPeriod.findFirst({
      where: { id: input.priorPeriodId, firmId: actor.firmId, clientId },
    });
    if (!prior) throw denied();

    if (prior.status !== 'CLOSED') {
      throw new UiError(409, 'gate.blocked', 'Only a CLOSED reporting period can be rolled forward to a successor.');
    }
    if (prior.revision !== input.revision) {
      throw new UiError(409, 'generation.stale', 'Prior period revision changed; refresh before rolling forward.');
    }
    if (startDate <= prior.endDate) {
      throw new UiError(400, 'mapping.invalid', 'Successor period start date must follow the closed predecessor end date.');
    }
    const existingSuccessor = await tx.clientReportingPeriod.findFirst({
      where: { firmId: actor.firmId, clientId, periodCode: input.code, basis: input.basis },
      select: { id: true },
    });
    if (existingSuccessor) {
      throw new UiError(409, 'idempotency.conflict', 'A reporting period with this code and basis already exists.');
    }

    const successor = await tx.clientReportingPeriod.create({
      data: {
        firmId: actor.firmId,
        clientId,
        periodCode: input.code,
        basis: input.basis,
        startDate,
        endDate,
        currency: input.currency,
        priorPeriodId: prior.id,
        createdByUserId: actor.userId,
        createdAt: new Date(),
      },
      select: { id: true, status: true, revision: true, periodCode: true, startDate: true, endDate: true },
    });

    const receipt = await tx.clientPeriodRollforwardReceipt.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId,
        priorPeriodId: prior.id,
        successorPeriodId: successor.id,
        priorRevision: prior.revision,
        sourceHash: input.sourceHash,
        priorClosing: priorClosing.toFixed(6),
        currentOpening: currentOpening.toFixed(6),
        residual: residual.toFixed(6),
        status: openingStatus,
        evidence: input.evidence,
        sourcePackageId: input.sourcePackageId ?? null,
        actorUserId: actor.userId,
        createdAt: new Date(),
      },
      select: { id: true, createdAt: true },
    });

    await tx.securityEvent.create({
      data: {
        actorId: actor.userId,
        action: 'accounting.period.rolled_forward',
        detail: {
          firmId: actor.firmId,
          clientId,
          priorPeriodId: prior.id,
          successorPeriodId: successor.id,
          receiptId: receipt.id,
          sourceHash: input.sourceHash,
        },
      },
    });

    return {
      id: successor.id,
      priorPeriodId: prior.id,
      receiptId: receipt.id,
      periodCode: successor.periodCode,
      status: successor.status,
      revision: successor.revision.toString(),
      residual: residual.toFixed(6),
      openingStatus,
      createdAt: receipt.createdAt.toISOString(),
    };
  });
}
