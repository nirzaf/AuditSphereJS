import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { readableUiScope } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';

const uuid = z.uuid().toLowerCase().refine((v) => v !== '00000000-0000-0000-0000-000000000000');
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const isoDate = z.iso.date();
const decimalStr = z.string().trim().regex(/^-?(0|[1-9][0-9]{0,12})(\.[0-9]{1,6})?$/);
const safeStr = (min: number, max: number) =>
  z.string().trim().min(min).max(max).refine((v) => !/\p{Cs}|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v));

const changeTypeEnum = z.enum(['RECLASSIFIED', 'RESTATED_ERROR', 'POLICY_TRANSITION', 'PROSPECTIVE_ESTIMATE_CHANGE']);
const maintenanceActionEnum = z.enum(['ROLL_FORWARD', 'CREATE_RESTATEMENT', 'APPROVE_RESTATEMENT']);

const rollInputSchema = z.strictObject({
  clientId: uuid,
  priorPeriodId: uuid,
  periodCode: safeStr(1, 100),
  startDate: isoDate,
  endDate: isoDate,
  basis: safeStr(1, 100),
  currency: z.string().trim().regex(/^[A-Z]{3}$/),
  sourceHash: sha256,
  priorClosingAmount: decimalStr,
  currentOpeningAmount: decimalStr,
  evidenceReference: safeStr(1, 2000),
  sourcePackageId: uuid.nullable(),
  expectedPriorRevision: z.number().int().min(1),
});

const restatementInputSchema = z.strictObject({
  clientId: uuid,
  periodId: uuid,
  originalPackageId: uuid,
  revisedPackageId: uuid,
  revisedBasis: safeStr(1, 100),
  reason: safeStr(1, 4000),
  evidenceReference: safeStr(1, 2000),
  changeType: changeTypeEnum,
  affectedPeriods: safeStr(1, 500),
});

const maintenanceIntentSchema = z.strictObject({
  requestId: uuid,
  reviewBasis: sha256,
  action: maintenanceActionEnum,
  rollForward: rollInputSchema.nullable(),
  restatement: restatementInputSchema.nullable(),
  restatementId: uuid.nullable(),
  reviewed: z.boolean(),
  expectedRequestHash: sha256.nullable(),
});

const directBridgeApproveSchema = z.strictObject({
  sourceHash: sha256,
  reviewed: z.literal(true),
  priorRevision: z.union([z.string().regex(/^[1-9][0-9]{0,18}$/), z.number().int().min(1)]).transform((v) => BigInt(v)),
  reason: safeStr(1, 2000).nullable().optional(),
});

const directRestatementCreateSchema = z.strictObject({
  periodId: uuid,
  originalPackageId: uuid,
  revisedPackageId: uuid,
  revisedBasis: safeStr(1, 100),
  reason: safeStr(1, 4000),
  evidenceReference: safeStr(1, 2000),
  changeType: changeTypeEnum.optional().default('RESTATED_ERROR'),
  affectedPeriods: safeStr(1, 500).optional().default('CURRENT'),
});

const directRestatementApproveSchema = z.strictObject({
  rationale: safeStr(1, 2000).nullable().optional(),
  reviewed: z.literal(true).optional(),
});

const receiptLookupQuerySchema = z.strictObject({
  requestHash: sha256,
});

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data;
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function isoDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function actorEpochString(actor: StaffSessionActor): string {
  // The page compares this with its own session. A person who was never signed out everywhere has 0.
  return BigInt(actor.generation || 0).toString();
}

async function authorizeClientAccounting(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  clientId: string,
  mode: 'READ' | 'WRITE' | 'REVIEW',
  lockClient = false,
) {
  if (!actor.staff) throw new UiError(403, 'access.denied');
  await requireStaffSession(tx, actor);

  if (lockClient) {
    await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${clientId}::uuid AND "firmId" = ${actor.firmId}::uuid FOR UPDATE`;
  }
  const client = await tx.client.findFirst({
    where: { id: clientId, firmId: actor.firmId },
    select: { id: true, firmId: true, name: true, legalName: true, status: true },
  });
  if (!client) throw new UiError(404, 'not.found', 'Client not found');

  const at = new Date();
  const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', at, clientId, tx);
  if (!readable || readable.engagements.length === 0) {
    throw new UiError(403, 'access.denied', 'Client engagement access is required');
  }
  const primaryEng = readable.engagements[0]!;
  const engScope = { firmId: actor.firmId, clientId, engagementId: primaryEng.id };

  const canManage =
    (await hasCapability(tx, actor.userId, 'ADJUSTMENT_MANAGE', engScope, at)) ||
    (await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', engScope, at));
  const canReview =
    (await hasCapability(tx, actor.userId, 'ADJUSTMENT_POST', engScope, at)) ||
    (await hasCapability(tx, actor.userId, 'REVIEW_RESOLVE', engScope, at)) ||
    (await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', engScope, at));

  if (mode === 'WRITE' && !canManage && !canReview) {
    throw new UiError(403, 'access.denied', 'Period maintenance preparation authority is required');
  }
  if (mode === 'REVIEW' && !canReview) {
    throw new UiError(403, 'access.denied', 'Independent accounting review authority is required');
  }
  if (lockClient && client.status === 'ARCHIVED') {
    throw new UiError(409, 'CLIENT_ARCHIVED', 'An active client record is required');
  }

  return {
    client,
    clientName: client.legalName ?? client.name,
    engagementIds: readable.engagements.map((e) => e.id),
    primaryEngagementId: primaryEng.id,
    canManage,
    canReview,
  };
}

async function loadClosedPeriodPackages(
  tx: Prisma.TransactionClient,
  firmId: string,
  clientId: string,
  periodIds: string[],
) {
  if (periodIds.length === 0) return new Map<string, Array<{ id: string; currency: string; calculationHash: string; engagementId: string }>>();
  const pkgs = await tx.financialPackage.findMany({
    where: {
      build: {
        firmId,
        clientId,
        mapping: {
          decision: {
            periodId: { in: periodIds },
          },
        },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      currency: true,
      calculationHash: true,
      build: {
        select: {
          engagementId: true,
          mapping: { select: { decision: { select: { periodId: true } } } },
        },
      },
    },
  });
  const byPeriod = new Map<string, Array<{ id: string; currency: string; calculationHash: string; engagementId: string }>>();
  for (const pkg of pkgs) {
    const pid = pkg.build.mapping.decision.periodId;
    const list = byPeriod.get(pid) ?? [];
    list.push({
      id: pkg.id,
      currency: pkg.currency,
      calculationHash: pkg.calculationHash,
      engagementId: pkg.build.engagementId,
    });
    byPeriod.set(pid, list);
  }
  return byPeriod;
}

/**
 * Returns closed periods (with immutable financial packages) and restatements for a client.
 * Serves both `/period-maintenance/clients/:id` and `/period-maintenance/clients/:clientId/context`.
 */
export async function getPeriodMaintenanceClientContext(actor: StaffSessionActor, clientId: string) {
  const cId = parseOrThrow(uuid, clientId);
  return db.$transaction(async (tx) => {
    const auth = await authorizeClientAccounting(tx, actor, cId, 'READ', false);

    const closedPeriods = await tx.clientReportingPeriod.findMany({
      where: { firmId: actor.firmId, clientId: cId, status: 'CLOSED' },
      orderBy: [{ endDate: 'desc' }, { id: 'asc' }],
      take: 2000,
    });
    const pkgMap = await loadClosedPeriodPackages(
      tx,
      actor.firmId,
      cId,
      closedPeriods.map((p) => p.id),
    );

    const restatements = await tx.clientPeriodRestatement.findMany({
      where: { firmId: actor.firmId, clientId: cId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: {
        period: { select: { periodCode: true } },
        approval: { select: { id: true } },
      },
      take: 20000,
    });

    return {
      periods: closedPeriods.map((p) => ({
        id: p.id,
        periodCode: p.periodCode,
        startDate: isoDateOnly(p.startDate),
        endDate: isoDateOnly(p.endDate),
        basis: p.basis,
        currency: p.currency,
        revision: Number(p.revision),
        packages: (pkgMap.get(p.id) ?? []).slice(0, 500).map((k) => ({
          id: k.id,
          currency: k.currency,
          hashPrefix: k.calculationHash.slice(0, 12),
        })),
      })),
      restatements: restatements.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        clientName: auth.clientName,
        periodCode: r.period.periodCode,
        revisedBasis: r.revisedBasis,
        status: r.approval ? 'APPROVED' : 'SUBMITTED',
        evidenceReference: r.evidenceReference,
        canReview: auth.canReview && !r.approval && r.createdByUserId !== actor.userId,
      })),
    };
  });
}

const overviewClientLimit = 5000;
const overviewRowLimit = 20000;

async function readPeriodMaintenanceOverview(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  if (!actor.staff) throw new UiError(403, 'scope.denied', 'Sign in with an authorized accounting identity.');
  await requireStaffSession(tx, actor);
  const readable = await readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), undefined, tx);
  const candidates = [...new Set((readable?.engagements ?? []).map((e) => e.clientId))].sort();
  if (candidates.length > overviewClientLimit) {
    throw new UiError(409, 'gate.blocked', 'The accounting scope exceeds the supported maintenance overview limit.');
  }
  // A client is in scope only where the client context read would also grant preparation or review authority.
  const scoped: { id: string; name: string; canReview: boolean }[] = [];
  for (const clientId of candidates) {
    const auth = await authorizeClientAccounting(tx, actor, clientId, 'READ', false);
    if (auth.canManage || auth.canReview) scoped.push({ id: clientId, name: auth.clientName, canReview: auth.canReview });
  }
  if (!scoped.length) {
    throw new UiError(403, 'scope.denied', 'Period maintenance requires a firm-wide or client accounting assignment.');
  }
  scoped.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const ids = scoped.map((c) => c.id);
  const names = new Map(scoped.map((c) => [c.id, c.name]));
  const reviewers = new Set(scoped.filter((c) => c.canReview).map((c) => c.id));
  const [periods, restatements] = await Promise.all([
    tx.clientReportingPeriod.findMany({
      where: { firmId: actor.firmId, clientId: { in: ids } },
      orderBy: [{ endDate: 'desc' }, { id: 'asc' }],
      take: overviewRowLimit + 1,
      select: { id: true, clientId: true, periodCode: true, startDate: true, endDate: true, status: true, revision: true,
        priorPeriod: { select: { periodCode: true } } },
    }),
    tx.clientPeriodRestatement.findMany({
      where: { firmId: actor.firmId, clientId: { in: ids } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: overviewRowLimit + 1,
      select: { id: true, clientId: true, revisedBasis: true, evidenceReference: true, createdByUserId: true,
        period: { select: { periodCode: true } }, approval: { select: { id: true } } },
    }),
  ]);
  if (periods.length > overviewRowLimit || restatements.length > overviewRowLimit) {
    throw new UiError(409, 'gate.blocked', 'The accounting scope exceeds the supported maintenance overview limit.');
  }
  return {
    clients: scoped.map((c) => ({ id: c.id, name: c.name })),
    periods: periods.map((p) => {
      if (p.revision > BigInt(Number.MAX_SAFE_INTEGER)) throw new UiError(409, 'gate.blocked', 'A period revision exceeds the supported range.');
      return {
        id: p.id, clientId: p.clientId, clientName: names.get(p.clientId) ?? 'Scoped client', periodCode: p.periodCode,
        startDate: isoDateOnly(p.startDate), endDate: isoDateOnly(p.endDate), status: p.status,
        revision: Number(p.revision), priorPeriodCode: p.priorPeriod?.periodCode ?? '\u2014',
      };
    }),
    restatements: restatements.map((r) => ({
      id: r.id, clientId: r.clientId, clientName: names.get(r.clientId) ?? 'Scoped client', periodCode: r.period.periodCode,
      revisedBasis: r.revisedBasis, status: r.approval ? 'APPROVED' : 'SUBMITTED', evidenceReference: r.evidenceReference,
      canReview: !r.approval && r.createdByUserId !== actor.userId && reviewers.has(r.clientId),
    })),
  };
}

/**
 * Source `PeriodMaintenanceQuery.OverviewAsync`: every period and restatement in the actor's accounting scope.
 * The scope is read twice; a change between the reads is refused so the screen never mixes two authorities.
 */
export async function getPeriodMaintenanceOverview(actor: StaffSessionActor, query: unknown) {
  if (!z.strictObject({}).safeParse(query ?? {}).success) throw new UiError(400, 'request.invalid');
  const read = (tx: Prisma.TransactionClient) => readPeriodMaintenanceOverview(tx, actor);
  const first = await db.$transaction(read, { isolationLevel: 'RepeatableRead' });
  const confirmed = await db.$transaction(read, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(first, confirmed)) {
    throw new UiError(409, 'revision.stale', 'Accounting scope changed; refresh the maintenance workspace.');
  }
  return confirmed;
}

/**
 * Lists immutable source financial packages for a closed reporting period (`decodeSources` contract).
 */
export async function listClientPeriodSources(actor: StaffSessionActor, clientId: string, periodId: string) {
  const cId = parseOrThrow(uuid, clientId);
  const pId = parseOrThrow(uuid, periodId);

  return db.$transaction(async (tx) => {
    await authorizeClientAccounting(tx, actor, cId, 'READ', false);
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: pId, firmId: actor.firmId, clientId: cId },
      select: { id: true, revision: true, currency: true },
    });
    if (!period) throw new UiError(404, 'not.found', 'Reporting period not found');

    const pkgs = await tx.financialPackage.findMany({
      where: {
        currency: period.currency,
        build: {
          firmId: actor.firmId,
          clientId: cId,
          mapping: { decision: { periodId: pId } },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 101,
      select: { id: true, calculationHash: true, currency: true },
    });
    const hasMore = pkgs.length > 100;
    const page = pkgs.slice(0, 100);
    return {
      periodId: period.id,
      revision: period.revision.toString(),
      hasMore,
      items: page.map((p) => ({
        id: p.id,
        hash: p.calculationHash,
        currency: p.currency,
      })),
    };
  });
}

/**
 * Independently approves an opening roll-forward bridge (`ClientPeriodRollforwardReceipt`).
 */
export async function approveOpeningBridge(
  actor: StaffSessionActor,
  clientId: string,
  bridgeId: string,
  body: unknown,
) {
  const cId = parseOrThrow(uuid, clientId);
  const bId = parseOrThrow(uuid, bridgeId);
  const input = parseOrThrow(directBridgeApproveSchema, body);

  return db.$transaction(async (tx) => {
    await authorizeClientAccounting(tx, actor, cId, 'REVIEW', true);
    const bridge = await tx.clientPeriodRollforwardReceipt.findFirst({
      where: { id: bId, firmId: actor.firmId, clientId: cId },
      include: { bridgeReviews: { orderBy: { reviewedAt: 'desc' }, take: 1 } },
    });
    if (!bridge) throw new UiError(404, 'not.found', 'Opening bridge not found');
    if (bridge.actorUserId === actor.userId) {
      throw new UiError(409, 'SELF_REVIEW_FORBIDDEN', 'Opening bridge approval must be performed by an independent reviewer');
    }
    if (!Decimal6.from(bridge.residual.toString()).isZero() || bridge.status !== 'RECONCILED') {
      throw new UiError(409, 'gate.blocked', 'An unexplained opening balance residual must be reconciled before the bridge can be approved');
    }
    if (bridge.sourceHash !== input.sourceHash) {
      throw new UiError(409, 'generation.stale', 'Opening bridge source hash mismatch');
    }
    if (bridge.priorRevision !== input.priorRevision) {
      throw new UiError(409, 'generation.stale', 'Opening bridge prior period revision mismatch');
    }
    if (bridge.bridgeReviews.length > 0 && !input.reason) {
      throw new UiError(400, 'request.invalid', 'A reason is required when re-confirming an already-approved opening bridge');
    }

    const review = await tx.clientOpeningBridgeReview.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId: cId,
        bridgeId: bridge.id,
        periodId: bridge.successorPeriodId,
        priorPeriodId: bridge.priorPeriodId,
        priorRevision: bridge.priorRevision,
        sourceHash: bridge.sourceHash,
        reason: input.reason ?? null,
        reviewerUserId: actor.userId,
      },
    });

    await tx.securityEvent.create({
      data: {
        actorId: actor.userId,
        action: 'accounting.opening_bridge.approved',
        detail: {
          firmId: actor.firmId,
          clientId: cId,
          bridgeId: bridge.id,
          reviewId: review.id,
          successorPeriodId: bridge.successorPeriodId,
        },
      },
    });

    return {
      value: {
        reviewId: review.id,
        bridgeId: bridge.id,
        periodId: bridge.successorPeriodId,
        priorPeriodId: bridge.priorPeriodId,
        status: 'APPROVED',
        reviewedByUserId: review.reviewerUserId,
        reviewedAt: review.reviewedAt.toISOString(),
      },
    };
  });
}

async function resolvePackageForRestatement(
  tx: Prisma.TransactionClient,
  firmId: string,
  clientId: string,
  periodId: string,
  packageId: string,
) {
  const pkg = await tx.financialPackage.findFirst({
    where: {
      id: packageId,
      build: {
        firmId,
        clientId,
        mapping: { decision: { periodId } },
      },
    },
    select: {
      id: true,
      calculationHash: true,
      currency: true,
      build: { select: { engagementId: true } },
    },
  });
  return pkg;
}

/**
 * Direct restatement creation endpoint: `POST /api/ui/accounting/clients/:id/restatements`.
 */
export async function createClientRestatement(actor: StaffSessionActor, clientId: string, body: unknown) {
  const cId = parseOrThrow(uuid, clientId);
  const input = parseOrThrow(directRestatementCreateSchema, body);

  return db.$transaction(async (tx) => {
    const auth = await authorizeClientAccounting(tx, actor, cId, 'WRITE', true);
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: input.periodId, firmId: actor.firmId, clientId: cId },
    });
    if (!period) throw new UiError(404, 'not.found', 'Reporting period not found');
    if (period.status !== 'CLOSED') {
      throw new UiError(409, 'state.conflict', 'Restatements can only be raised against a CLOSED reporting period');
    }
    if (input.originalPackageId === input.revisedPackageId) {
      throw new UiError(400, 'request.invalid', 'Original and revised packages must be distinct');
    }
    const origPkg = await resolvePackageForRestatement(tx, actor.firmId, cId, period.id, input.originalPackageId);
    const revPkg = await resolvePackageForRestatement(tx, actor.firmId, cId, period.id, input.revisedPackageId);
    if (!origPkg || !revPkg) {
      throw new UiError(404, 'not.found', 'Original and revised financial packages must belong to the target period');
    }
    if (origPkg.calculationHash === revPkg.calculationHash) {
      throw new UiError(409, 'state.conflict', 'Revised package hash must differ from original package hash');
    }

    const created = await tx.clientPeriodRestatement.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId: cId,
        engagementId: revPkg.build.engagementId || auth.primaryEngagementId,
        periodId: period.id,
        originalPackageId: origPkg.id,
        originalPackageHash: origPkg.calculationHash,
        revisedPackageId: revPkg.id,
        revisedPackageHash: revPkg.calculationHash,
        revisedBasis: input.revisedBasis,
        changeType: input.changeType,
        affectedPeriods: input.affectedPeriods,
        reason: input.reason,
        evidenceReference: input.evidenceReference,
        createdByUserId: actor.userId,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: created.engagementId,
        actorId: actor.userId,
        action: 'ACCOUNTING_PERIOD_RESTATEMENT_CREATED',
        payload: {
          restatementId: created.id,
          periodId: created.periodId,
          originalPackageId: created.originalPackageId,
          revisedPackageId: created.revisedPackageId,
          changeType: created.changeType,
        },
      },
    });

    return {
      value: {
        id: created.id,
        clientId: created.clientId,
        periodId: created.periodId,
        engagementId: created.engagementId,
        status: 'SUBMITTED',
        changeType: created.changeType,
        revisedBasis: created.revisedBasis,
        createdAt: created.createdAt.toISOString(),
      },
    };
  });
}

/**
 * Direct restatement independent approval endpoint: `POST /api/ui/accounting/restatements/:id/approve`.
 */
export async function approveClientRestatement(actor: StaffSessionActor, restatementId: string, body: unknown) {
  const rId = parseOrThrow(uuid, restatementId);
  const input = parseOrThrow(directRestatementApproveSchema, body ?? {});

  return db.$transaction(async (tx) => {
    const restatement = await tx.clientPeriodRestatement.findFirst({
      where: { id: rId, firmId: actor.firmId },
      include: { approval: true },
    });
    if (!restatement) throw new UiError(404, 'not.found', 'Restatement not found');

    await authorizeClientAccounting(tx, actor, restatement.clientId, 'REVIEW', true);
    if (restatement.approval) {
      throw new UiError(409, 'state.conflict', 'Restatement has already been approved');
    }
    if (restatement.createdByUserId === actor.userId) {
      throw new UiError(409, 'SELF_REVIEW_FORBIDDEN', 'Independent restatement approval cannot be performed by the preparer');
    }

    const approval = await tx.clientPeriodRestatementApproval.create({
      data: {
        id: randomUUID(),
        firmId: restatement.firmId,
        clientId: restatement.clientId,
        restatementId: restatement.id,
        approvedByUserId: actor.userId,
        rationale: input.rationale ?? null,
      },
    });

    await tx.auditEvent.create({
      data: {
        engagementId: restatement.engagementId,
        actorId: actor.userId,
        action: 'ACCOUNTING_PERIOD_RESTATEMENT_APPROVED',
        payload: {
          restatementId: restatement.id,
          approvalId: approval.id,
          periodId: restatement.periodId,
        },
      },
    });

    return {
      value: {
        approvalId: approval.id,
        restatementId: restatement.id,
        periodId: restatement.periodId,
        status: 'APPROVED',
        approvedByUserId: approval.approvedByUserId,
        approvedAt: approval.approvedAt.toISOString(),
      },
    };
  });
}

async function evaluateMaintenanceCommand(
  tx: Prisma.TransactionClient,
  actor: StaffSessionActor,
  clientId: string,
  intent: z.infer<typeof maintenanceIntentSchema>,
) {
  const mode = intent.action === 'APPROVE_RESTATEMENT' ? 'REVIEW' : 'WRITE';
  const auth = await authorizeClientAccounting(tx, actor, clientId, mode, false);
  const blockers: string[] = [];

  if (intent.action === 'ROLL_FORWARD') {
    if (!intent.rollForward || intent.restatement !== null || intent.restatementId !== null) {
      throw new UiError(400, 'request.invalid', 'ROLL_FORWARD requires rollForward payload only');
    }
    const rf = intent.rollForward;
    if (rf.clientId !== clientId) throw new UiError(400, 'request.invalid', 'clientId mismatch');
    const prior = await tx.clientReportingPeriod.findFirst({
      where: { id: rf.priorPeriodId, firmId: actor.firmId, clientId },
    });
    if (!prior) throw new UiError(404, 'not.found', 'Prior reporting period not found');
    if (prior.status !== 'CLOSED') blockers.push('Prior period must be CLOSED before rolling forward.');
    if (Number(prior.revision) !== rf.expectedPriorRevision) blockers.push('Prior period revision changed.');
    if (rf.startDate > rf.endDate) blockers.push('Successor start date must not follow end date.');
    if (rf.startDate <= isoDateOnly(prior.endDate)) blockers.push('Successor start date must follow prior period end date.');
    const priorDec = Decimal6.from(rf.priorClosingAmount);
    const openDec = Decimal6.from(rf.currentOpeningAmount);
    const dup = await tx.clientReportingPeriod.findFirst({
      where: { firmId: actor.firmId, clientId, periodCode: rf.periodCode, basis: rf.basis },
      select: { id: true },
    });
    if (dup) blockers.push('A reporting period with this periodCode and basis already exists.');

    const canonicalRoll = {
      ...rf,
      priorClosingAmount: priorDec.toFixed(),
      currentOpeningAmount: openDec.toFixed(),
    };
    const canonicalInput = {
      requestId: intent.requestId,
      reviewBasis: intent.reviewBasis,
      action: intent.action,
      rollForward: canonicalRoll,
      restatement: null,
      restatementId: null,
      reviewed: false,
      expectedRequestHash: null,
    };
    const state = {
      clientId,
      action: intent.action,
      periodId: prior.id,
      restatementId: null,
      reviewBasis: intent.reviewBasis,
      canProceed: blockers.length === 0,
      blockers,
    };
    const requestHash = sha256Json({ actorId: actor.userId, actorEpoch: actorEpochString(actor), state, canonicalInput });
    return {
      auth,
      state,
      canonicalInput,
      requestHash,
      summary: `Roll forward closed period ${prior.periodCode} to draft ${rf.periodCode} (${rf.startDate} to ${rf.endDate}, ${rf.currency}).`,
      approvalDetail: null,
      prior,
      restatementRecord: null,
      origPkg: null,
      revPkg: null,
    };
  }

  if (intent.action === 'CREATE_RESTATEMENT') {
    if (!intent.restatement || intent.rollForward !== null || intent.restatementId !== null) {
      throw new UiError(400, 'request.invalid', 'CREATE_RESTATEMENT requires restatement payload only');
    }
    const rs = intent.restatement;
    if (rs.clientId !== clientId) throw new UiError(400, 'request.invalid', 'clientId mismatch');
    const period = await tx.clientReportingPeriod.findFirst({
      where: { id: rs.periodId, firmId: actor.firmId, clientId },
    });
    if (!period) throw new UiError(404, 'not.found', 'Reporting period not found');
    if (period.status !== 'CLOSED') blockers.push('Target period must be CLOSED.');
    if (rs.originalPackageId === rs.revisedPackageId) blockers.push('Original and revised packages must differ.');
    const origPkg = await resolvePackageForRestatement(tx, actor.firmId, clientId, period.id, rs.originalPackageId);
    const revPkg = await resolvePackageForRestatement(tx, actor.firmId, clientId, period.id, rs.revisedPackageId);
    if (!origPkg || !revPkg) blockers.push('Original and revised financial packages must belong to the selected period.');
    else if (origPkg.calculationHash === revPkg.calculationHash) blockers.push('Revised package hash must differ from original package hash.');

    const canonicalInput = {
      requestId: intent.requestId,
      reviewBasis: intent.reviewBasis,
      action: intent.action,
      rollForward: null,
      restatement: rs,
      restatementId: null,
      reviewed: false,
      expectedRequestHash: null,
    };
    const state = {
      clientId,
      action: intent.action,
      periodId: period.id,
      restatementId: null,
      reviewBasis: intent.reviewBasis,
      canProceed: blockers.length === 0,
      blockers,
    };
    const requestHash = sha256Json({ actorId: actor.userId, actorEpoch: actorEpochString(actor), state, canonicalInput });
    return {
      auth,
      state,
      canonicalInput,
      requestHash,
      summary: `Create ${rs.changeType} restatement on closed period ${period.periodCode} (${rs.revisedBasis}).`,
      approvalDetail: null,
      prior: period,
      restatementRecord: null,
      origPkg,
      revPkg,
    };
  }

  // APPROVE_RESTATEMENT
  if (!intent.restatementId || intent.rollForward !== null || intent.restatement !== null) {
    throw new UiError(400, 'request.invalid', 'APPROVE_RESTATEMENT requires restatementId only');
  }
  const restatement = await tx.clientPeriodRestatement.findFirst({
    where: { id: intent.restatementId, firmId: actor.firmId, clientId },
    include: { period: true, approval: true },
  });
  if (!restatement) throw new UiError(404, 'not.found', 'Restatement not found');
  if (restatement.approval) blockers.push('Restatement is already approved.');
  if (restatement.createdByUserId === actor.userId) blockers.push('Independent reviewer required; preparer cannot approve own restatement.');

  const canonicalInput = {
    requestId: intent.requestId,
    reviewBasis: intent.reviewBasis,
    action: intent.action,
    rollForward: null,
    restatement: null,
    restatementId: restatement.id,
    reviewed: false,
    expectedRequestHash: null,
  };
  const state = {
    clientId,
    action: intent.action,
    periodId: restatement.periodId,
    restatementId: restatement.id,
    reviewBasis: intent.reviewBasis,
    canProceed: blockers.length === 0,
    blockers,
  };
  const requestHash = sha256Json({ actorId: actor.userId, actorEpoch: actorEpochString(actor), state, canonicalInput });
  const approvalDetail = {
    restatementId: restatement.id,
    clientId: restatement.clientId,
    engagementId: restatement.engagementId,
    periodId: restatement.periodId,
    periodCode: restatement.period.periodCode,
    periodStart: isoDateOnly(restatement.period.startDate),
    periodEnd: isoDateOnly(restatement.period.endDate),
    currency: restatement.period.currency,
    originalPackageId: restatement.originalPackageId,
    originalPackageHash: restatement.originalPackageHash,
    revisedPackageId: restatement.revisedPackageId,
    revisedPackageHash: restatement.revisedPackageHash,
    revisedBasis: restatement.revisedBasis,
    changeType: restatement.changeType as z.infer<typeof changeTypeEnum>,
    affectedPeriods: restatement.affectedPeriods,
    reason: restatement.reason,
    evidenceReference: restatement.evidenceReference,
    status: (restatement.approval ? 'APPROVED' : 'SUBMITTED') as 'SUBMITTED' | 'APPROVED',
    createdByUserId: restatement.createdByUserId,
    createdAt: restatement.createdAt.toISOString(),
  };

  return {
    auth,
    state,
    canonicalInput,
    requestHash,
    summary: `Independently approve ${restatement.changeType} restatement on closed period ${restatement.period.periodCode}.`,
    approvalDetail,
    prior: restatement.period,
    restatementRecord: restatement,
    origPkg: null,
    revPkg: null,
  };
}

const stateQuery = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['ROLL_FORWARD', 'CREATE_RESTATEMENT']), periodId: uuid }),
  z.strictObject({ action: z.literal('APPROVE_RESTATEMENT'), restatementId: uuid }),
]);

/** What the maintenance screens read before a preview: whether the action can start, and a fingerprint of what was read. */
export async function periodMaintenanceState(actor: StaffSessionActor, clientId: string, query: unknown) {
  const cId = parseOrThrow(uuid, clientId), input = parseOrThrow(stateQuery, query);
  return db.$transaction(async (tx) => {
    await authorizeClientAccounting(tx, actor, cId, input.action === 'APPROVE_RESTATEMENT' ? 'REVIEW' : 'WRITE');
    const where = { firmId: actor.firmId, clientId: cId };
    const restatement = input.action === 'APPROVE_RESTATEMENT' ? await tx.clientPeriodRestatement.findFirst({
      where: { ...where, id: input.restatementId }, select: { id: true, periodId: true, createdByUserId: true, approval: { select: { id: true } } } }) : null;
    const periodId = 'periodId' in input ? input.periodId : restatement?.periodId;
    const period = periodId ? await tx.clientReportingPeriod.findFirst({ where: { ...where, id: periodId }, select: { id: true, status: true, revision: true } }) : null;
    if (!period) throw new UiError(403, 'scope.denied');
    const blockers: string[] = [];
    if (!restatement && period.status !== 'CLOSED') blockers.push('Close the period first. A Partner closes it on the page of the period.');
    if (restatement?.approval) blockers.push('This restatement is already approved.');
    if (restatement?.createdByUserId === actor.userId) blockers.push('Another person must approve this restatement.');
    return { clientId: cId, action: input.action, periodId: period.id, restatementId: restatement?.id ?? null, canProceed: !blockers.length, blockers,
      reviewBasis: sha256Json(['period-maintenance-state.v1', actor.firmId, actor.userId, actorEpochString(actor), cId, input.action, period.id, period.status, String(period.revision),
        restatement?.id ?? null, !!restatement?.approval]) };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function previewPeriodMaintenanceAction(actor: StaffSessionActor, clientId: string, body: unknown) {
  const cId = parseOrThrow(uuid, clientId);
  const intent = parseOrThrow(maintenanceIntentSchema, body);
  if (intent.reviewed || intent.expectedRequestHash !== null) {
    throw new UiError(400, 'request.invalid', 'Preview requires reviewed: false and expectedRequestHash: null');
  }
  return db.$transaction(async (tx) => {
    const evalRes = await evaluateMaintenanceCommand(tx, actor, cId, intent);
    return {
      value: {
        requestId: intent.requestId,
        requestHash: evalRes.requestHash,
        state: evalRes.state,
        canonicalInput: evalRes.canonicalInput,
        summary: evalRes.summary,
        approvalDetail: evalRes.approvalDetail,
      },
    };
  });
}

function toMaintenanceReceiptView(row: {
  id: string;
  clientId: string;
  actorId: string;
  actorEpoch: bigint;
  requestId: string;
  requestHash: string;
  action: string;
  reviewBasis: string;
  periodId: string;
  restatementId: string | null;
  resultStatus: string;
  createdAt: Date;
}) {
  return {
    id: row.id,
    clientId: row.clientId,
    actorId: row.actorId,
    actorEpoch: row.actorEpoch.toString(),
    requestId: row.requestId,
    requestHash: row.requestHash,
    action: row.action,
    reviewBasis: row.reviewBasis,
    createdAt: row.createdAt.toISOString(),
    result: {
      periodId: row.periodId,
      restatementId: row.restatementId,
      status: row.resultStatus,
    },
  };
}

export async function executePeriodMaintenanceAction(actor: StaffSessionActor, clientId: string, body: unknown) {
  const cId = parseOrThrow(uuid, clientId);
  const intent = parseOrThrow(maintenanceIntentSchema, body);
  if (!intent.reviewed || !intent.expectedRequestHash) {
    throw new UiError(400, 'request.invalid', 'Execution requires reviewed: true and expectedRequestHash');
  }

  return db.$transaction(async (tx) => {
    const mode = intent.action === 'APPROVE_RESTATEMENT' ? 'REVIEW' : 'WRITE';
    await authorizeClientAccounting(tx, actor, cId, mode, true);

    const prior = await tx.periodMaintenanceCommandReceipt.findUnique({
      where: {
        firmId_clientId_actorId_requestId: {
          firmId: actor.firmId,
          clientId: cId,
          actorId: actor.userId,
          requestId: intent.requestId,
        },
      },
    });
    if (prior) {
      if (
        prior.actorSessionId !== actor.sessionId ||
        prior.actorEpoch.toString() !== actorEpochString(actor) ||
        prior.action !== intent.action ||
        prior.reviewBasis !== intent.reviewBasis ||
        prior.requestHash !== intent.expectedRequestHash
      ) {
        throw new UiError(409, 'state.conflict', 'Request identity already committed with different parameters');
      }
      return { value: toMaintenanceReceiptView(prior) };
    }

    const evalRes = await evaluateMaintenanceCommand(tx, actor, cId, {
      ...intent,
      reviewed: false,
      expectedRequestHash: null,
    });
    if (evalRes.requestHash !== intent.expectedRequestHash) {
      throw new UiError(409, 'generation.stale', 'Command basis changed; refresh the maintenance preview');
    }
    if (!evalRes.state.canProceed) {
      throw new UiError(409, 'state.conflict', evalRes.state.blockers.join(' '));
    }

    let resultPeriodId = evalRes.state.periodId;
    let resultRestatementId: string | null = evalRes.state.restatementId;
    let resultStatus: 'DRAFT' | 'SUBMITTED' | 'APPROVED';

    if (intent.action === 'ROLL_FORWARD') {
      const rf = evalRes.canonicalInput.rollForward!;
      const residual = Decimal6.from(rf.currentOpeningAmount).subtract(Decimal6.from(rf.priorClosingAmount));
      const status = residual.isZero() ? 'RECONCILED' : 'UNEXPLAINED';
      const successor = await tx.clientReportingPeriod.create({
        data: {
          firmId: actor.firmId,
          clientId: cId,
          periodCode: rf.periodCode,
          basis: rf.basis,
          startDate: new Date(`${rf.startDate}T00:00:00.000Z`),
          endDate: new Date(`${rf.endDate}T00:00:00.000Z`),
          currency: rf.currency,
          priorPeriodId: rf.priorPeriodId,
          createdByUserId: actor.userId,
          createdAt: new Date(),
        },
      });
      await tx.clientPeriodRollforwardReceipt.create({
        data: {
          id: randomUUID(),
          firmId: actor.firmId,
          clientId: cId,
          priorPeriodId: rf.priorPeriodId,
          successorPeriodId: successor.id,
          priorRevision: BigInt(rf.expectedPriorRevision),
          sourceHash: rf.sourceHash,
          priorClosing: rf.priorClosingAmount,
          currentOpening: rf.currentOpeningAmount,
          residual: residual.toFixed(),
          status,
          evidence: rf.evidenceReference,
          sourcePackageId: rf.sourcePackageId,
          actorUserId: actor.userId,
          createdAt: new Date(),
        },
      });
      resultPeriodId = successor.id;
      resultRestatementId = null;
      resultStatus = 'DRAFT';
    } else if (intent.action === 'CREATE_RESTATEMENT') {
      const rs = evalRes.canonicalInput.restatement!;
      const created = await tx.clientPeriodRestatement.create({
        data: {
          id: randomUUID(),
          firmId: actor.firmId,
          clientId: cId,
          engagementId: evalRes.revPkg!.build.engagementId || evalRes.auth.primaryEngagementId,
          periodId: rs.periodId,
          originalPackageId: evalRes.origPkg!.id,
          originalPackageHash: evalRes.origPkg!.calculationHash,
          revisedPackageId: evalRes.revPkg!.id,
          revisedPackageHash: evalRes.revPkg!.calculationHash,
          revisedBasis: rs.revisedBasis,
          changeType: rs.changeType,
          affectedPeriods: rs.affectedPeriods,
          reason: rs.reason,
          evidenceReference: rs.evidenceReference,
          createdByUserId: actor.userId,
        },
      });
      resultPeriodId = created.periodId;
      resultRestatementId = created.id;
      resultStatus = 'SUBMITTED';
    } else {
      const rec = evalRes.restatementRecord!;
      await tx.clientPeriodRestatementApproval.create({
        data: {
          id: randomUUID(),
          firmId: actor.firmId,
          clientId: cId,
          restatementId: rec.id,
          approvedByUserId: actor.userId,
        },
      });
      resultPeriodId = rec.periodId;
      resultRestatementId = rec.id;
      resultStatus = 'APPROVED';
    }

    const receiptRow = await tx.periodMaintenanceCommandReceipt.create({
      data: {
        id: randomUUID(),
        firmId: actor.firmId,
        clientId: cId,
        actorId: actor.userId,
        actorSessionId: actor.sessionId,
        actorEpoch: BigInt(actorEpochString(actor)),
        requestId: intent.requestId,
        requestHash: evalRes.requestHash,
        action: intent.action,
        reviewBasis: intent.reviewBasis,
        periodId: resultPeriodId,
        restatementId: resultRestatementId,
        resultStatus,
        canonicalInputJson: evalRes.canonicalInput as unknown as Prisma.InputJsonValue,
      },
    });

    await tx.securityEvent.create({
      data: {
        actorId: actor.userId,
        action: `accounting.period_maintenance.${intent.action.toLowerCase()}`,
        detail: {
          firmId: actor.firmId,
          clientId: cId,
          requestId: intent.requestId,
          periodId: resultPeriodId,
          restatementId: resultRestatementId,
        },
      },
    });

    return { value: toMaintenanceReceiptView(receiptRow) };
  });
}

export async function lookupPeriodMaintenanceReceipt(
  actor: StaffSessionActor,
  clientId: string,
  requestId: string,
  query: unknown,
) {
  const cId = parseOrThrow(uuid, clientId);
  const reqId = parseOrThrow(uuid, requestId);
  const q = parseOrThrow(receiptLookupQuerySchema, query);

  return db.$transaction(async (tx) => {
    await authorizeClientAccounting(tx, actor, cId, 'READ', false);
    const row = await tx.periodMaintenanceCommandReceipt.findUnique({
      where: {
        firmId_clientId_actorId_requestId: {
          firmId: actor.firmId,
          clientId: cId,
          actorId: actor.userId,
          requestId: reqId,
        },
      },
    });
    if (!row) return { found: false, receipt: null };
    if (
      row.actorSessionId !== actor.sessionId ||
      row.actorEpoch.toString() !== actorEpochString(actor) ||
      row.requestHash !== q.requestHash
    ) {
      throw new UiError(409, 'state.conflict', 'Receipt identity does not match actor session or request hash');
    }
    return { found: true, receipt: toMaintenanceReceiptView(row) };
  });
}
