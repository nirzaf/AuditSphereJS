import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { storageProvider } from '../../platform/storage.js';
import { UiError } from '../../platform/ui-errors.js';
import { currentAdministrator, type TenantActor } from './tenant-administration.js';

const NIL = '00000000-0000-0000-0000-000000000000';
const guid = z.string().trim().pipe(z.guid()).transform((v) => v.toLowerCase()).refine((v) => v !== NIL, 'Non-nil UUID required.');
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/i).transform((v) => v.toLowerCase());
const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'Control characters are not allowed.');
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

const previewSchema = z.strictObject({
  requestId: guid,
  action: z.enum(['BACKFILL', 'CLEANUP']),
  reason: trimmed(5, 1000),
});

const executeSchema = z.strictObject({
  requestId: guid,
  action: z.enum(['BACKFILL', 'CLEANUP']),
  reason: trimmed(5, 1000),
  reviewBasis: sha256Hex,
  requestHash: sha256Hex,
  reviewed: z.literal(true),
});

async function requireAdmin(actor: TenantActor) {
  if (!(await currentAdministrator(actor))) {
    throw new UiError(403, 'scope.denied', 'Current firm-wide Administrator access is required.');
  }
}

type PlanSummary = {
  action: 'BACKFILL' | 'CLEANUP';
  firmId: string;
  storageProvider: string;
  candidateCount: number;
  totalBytes: number;
  sampleIds: string[];
  reviewBasis: string;
  observedAt: string;
};

async function computeBackfillPlan(client: Prisma.TransactionClient | typeof db, firmId: string, now: Date): Promise<PlanSummary> {
  const candidates = await client.storedObject.findMany({
    where: {
      engagement: { firmId },
      reference: null,
      status: { in: ['PENDING', 'REFERENCED'] },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 500,
    select: { id: true, key: true, sha256: true, status: true },
  });
  const totalBytes = 0;
  const reviewBasis = sha256(
    JSON.stringify({
      action: 'BACKFILL',
      firmId,
      candidates: candidates.map((c) => `${c.id}:${c.sha256}:${c.status}`),
    }),
  );
  return {
    action: 'BACKFILL',
    firmId,
    storageProvider: storageProvider(),
    candidateCount: candidates.length,
    totalBytes,
    sampleIds: candidates.slice(0, 25).map((c) => c.id),
    reviewBasis,
    observedAt: now.toISOString(),
  };
}

async function computeCleanupPlan(client: Prisma.TransactionClient | typeof db, firmId: string, now: Date): Promise<PlanSummary> {
  const staleSessions = await client.documentUploadSession.findMany({
    where: {
      firmId,
      status: { in: ['INITIATED', 'STORED'] },
      expiresAt: { lt: now },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 500,
    select: { id: true, maxSizeBytes: true, expiresAt: true },
  });
  const totalBytes = staleSessions.reduce((sum, item) => sum + item.maxSizeBytes, 0);
  const reviewBasis = sha256(
    JSON.stringify({
      action: 'CLEANUP',
      firmId,
      sessions: staleSessions.map((s) => `${s.id}:${s.expiresAt.toISOString()}`),
    }),
  );
  return {
    action: 'CLEANUP',
    firmId,
    storageProvider: storageProvider(),
    candidateCount: staleSessions.length,
    totalBytes,
    sampleIds: staleSessions.slice(0, 25).map((s) => s.id),
    reviewBasis,
    observedAt: now.toISOString(),
  };
}

function commandRequestHash(params: {
  firmId: string;
  actorId: string;
  requestId: string;
  action: 'BACKFILL' | 'CLEANUP';
  reason: string;
  reviewBasis: string;
}): string {
  return sha256(
    JSON.stringify([
      params.firmId,
      params.actorId,
      params.requestId,
      params.action,
      params.reason,
      params.reviewBasis,
    ]),
  );
}

/** `GET /api/ui/administration/pbc-storage/backfill/plan` */
export async function getPbcStorageBackfillPlan(actor: StaffSessionActor) {
  await requireAdmin(actor);
  return computeBackfillPlan(db, actor.firmId, new Date());
}

/** `GET /api/ui/administration/pbc-storage/cleanup/plan` */
export async function getPbcStorageCleanupPlan(actor: StaffSessionActor) {
  await requireAdmin(actor);
  return computeCleanupPlan(db, actor.firmId, new Date());
}

/** `GET /api/ui/administration/pbc-storage/commands/state` */
export async function getPbcStorageCommandState(actor: StaffSessionActor) {
  await requireAdmin(actor);
  const now = new Date();
  const [backfill, cleanup, receipts, versions] = await Promise.all([
    computeBackfillPlan(db, actor.firmId, now),
    computeCleanupPlan(db, actor.firmId, now),
    db.pbcStorageCommandReceipt.findMany({
      where: { firmId: actor.firmId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
    }),
    db.documentVersion.groupBy({ by: ['provider'], where: { document: { engagement: { firmId: actor.firmId } } }, _count: { _all: true }, _sum: { sizeBytes: true }, orderBy: { provider: 'asc' } }),
  ]);
  const people = new Map((await db.user.findMany({ where: { id: { in: receipts.map(row => row.actorId) } }, select: { id: true, displayName: true } })).map(row => [row.id, row.displayName]));
  return {
    firmId: actor.firmId,
    places: versions.map(row => ({ provider: row.provider, files: row._count._all, bytes: Number(row._sum.sizeBytes ?? 0) })),
    storageProvider: storageProvider(),
    backfill,
    cleanup,
    recentReceipts: receipts.map((r) => ({
      receiptId: r.id,
      requestId: r.requestId,
      action: r.action,
      reason: r.reason,
      reviewBasis: r.reviewBasis,
      requestHash: r.requestHash,
      candidateCount: r.candidateCount,
      status: r.status,
      actorId: r.actorId,
      actorName: people.get(r.actorId) ?? 'Administrator',
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

/** `POST /api/ui/administration/pbc-storage/commands/preview` */
export async function previewPbcStorageCommand(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a valid requestId, action (BACKFILL or CLEANUP), and reason.');
  }
  const { requestId, action, reason } = parsed.data;
  const now = new Date();
  const plan = action === 'BACKFILL'
    ? await computeBackfillPlan(db, actor.firmId, now)
    : await computeCleanupPlan(db, actor.firmId, now);
  const requestHash = commandRequestHash({
    firmId: actor.firmId,
    actorId: actor.userId,
    requestId,
    action,
    reason,
    reviewBasis: plan.reviewBasis,
  });

  return {
    requestId,
    action,
    reason,
    candidateCount: plan.candidateCount,
    totalBytes: plan.totalBytes,
    sampleIds: plan.sampleIds,
    reviewBasis: plan.reviewBasis,
    requestHash,
    ready: true,
    observedAt: plan.observedAt,
  };
}

/** `POST /api/ui/administration/pbc-storage/commands/actions` */
export async function executePbcStorageCommand(actor: StaffSessionActor, body: unknown) {
  await requireAdmin(actor);
  const parsed = executeSchema.safeParse(body);
  if (!parsed.success) {
    throw new UiError(400, 'request.invalid', 'Provide a reviewed PBC storage command matching the current preview.');
  }
  const input = parsed.data;

  return db.$transaction(async (tx) => {
    const replay = await tx.pbcStorageCommandReceipt.findUnique({
      where: {
        firmId_actorId_requestId: {
          firmId: actor.firmId,
          actorId: actor.userId,
          requestId: input.requestId,
        },
      },
    });
    if (replay) {
      if (replay.requestHash !== input.requestHash) {
        throw new UiError(409, 'idempotency.conflict', 'This requestId was already used for a different PBC storage command.');
      }
      return {
        receiptId: replay.id,
        requestId: replay.requestId,
        action: replay.action,
        reason: replay.reason,
        reviewBasis: replay.reviewBasis,
        requestHash: replay.requestHash,
        candidateCount: replay.candidateCount,
        status: replay.status,
        replayed: true,
        createdAt: replay.createdAt.toISOString(),
      };
    }

    const now = new Date();
    const currentPlan = input.action === 'BACKFILL'
      ? await computeBackfillPlan(tx, actor.firmId, now)
      : await computeCleanupPlan(tx, actor.firmId, now);

    const expectedHash = commandRequestHash({
      firmId: actor.firmId,
      actorId: actor.userId,
      requestId: input.requestId,
      action: input.action,
      reason: input.reason,
      reviewBasis: currentPlan.reviewBasis,
    });
    if (currentPlan.reviewBasis !== input.reviewBasis || expectedHash !== input.requestHash) {
      throw new UiError(409, 'revision.stale', 'PBC storage candidates changed since preview. Preview again before executing.');
    }

    let status: string;
    if (input.action === 'CLEANUP') {
      if (currentPlan.candidateCount > 0) {
        await tx.documentUploadSession.updateMany({
          where: {
            firmId: actor.firmId,
            status: { in: ['INITIATED', 'STORED'] },
            expiresAt: { lt: now },
          },
          data: { status: 'EXPIRED', version: { increment: 1 } },
        });
      }
      status = currentPlan.candidateCount > 0 ? 'COMPLETED' : 'NO_OP';
    } else {
      // No job moves or repairs files, so a request is never reported as queued.
      status = currentPlan.candidateCount === 0 ? 'NO_OP' : 'BLOCKED_EXTERNAL';
    }

    const receiptId = randomUUID();
    await tx.pbcStorageCommandReceipt.create({
      data: {
        id: receiptId,
        firmId: actor.firmId,
        actorId: actor.userId,
        actorSessionId: actor.sessionId,
        actorEpoch: BigInt(actor.generation),
        requestId: input.requestId,
        action: input.action,
        reason: input.reason,
        reviewBasis: currentPlan.reviewBasis,
        requestHash: expectedHash,
        candidateCount: currentPlan.candidateCount,
        status,
        createdAt: now,
      },
    });

    await recordSecurityEvent(tx, {
      actorId: actor.userId,
      action: `PBC_STORAGE_${input.action}`,
      detail: {
        firmId: actor.firmId,
        receiptId,
        requestId: input.requestId,
        candidateCount: currentPlan.candidateCount,
        status,
      },
    });

    return {
      receiptId,
      requestId: input.requestId,
      action: input.action,
      reason: input.reason,
      reviewBasis: currentPlan.reviewBasis,
      requestHash: expectedHash,
      candidateCount: currentPlan.candidateCount,
      status,
      replayed: false,
      createdAt: now.toISOString(),
    };
  });
}

/** `GET /api/ui/administration/pbc-storage/commands/receipts/:requestId` */
export async function getPbcStorageCommandReceipt(actor: StaffSessionActor, requestIdRaw: string, query: unknown) {
  await requireAdmin(actor);
  const parsedId = guid.safeParse(requestIdRaw);
  if (!parsedId.success) throw new UiError(400, 'request.invalid', 'Valid requestId is required.');

  const receipt = await db.pbcStorageCommandReceipt.findUnique({
    where: {
      firmId_actorId_requestId: {
        firmId: actor.firmId,
        actorId: actor.userId,
        requestId: parsedId.data,
      },
    },
  });
  if (!receipt) throw new UiError(404, 'receipt.not-found', 'No PBC storage command receipt was found for this requestId.');

  const raw = query && typeof query === 'object' ? (query as Record<string, unknown>) : {};
  if (typeof raw.requestHash === 'string' && raw.requestHash.length > 0 && receipt.requestHash !== raw.requestHash.toLowerCase()) {
    throw new UiError(409, 'idempotency.conflict', 'The recorded PBC storage receipt does not match the supplied requestHash.');
  }

  return {
    receiptId: receipt.id,
    requestId: receipt.requestId,
    action: receipt.action,
    reason: receipt.reason,
    reviewBasis: receipt.reviewBasis,
    requestHash: receipt.requestHash,
    candidateCount: receipt.candidateCount,
    status: receipt.status,
    createdAt: receipt.createdAt.toISOString(),
  };
}
