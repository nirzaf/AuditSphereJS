import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uuidv7 } from '../practice/firm-ledger.js';
import { currentAdministrator } from './tenant-administration.js';

/**
 * Administrator oversight access evidence (source AdministratorOversightAccessEvidence, D-P64). A registered read-only
 * oversight projection records one immutable row before it discloses anything to a firm-wide Administrator who holds
 * no operational role for it. The row names the operation and resource, never query text or content.
 */
export const OVERSIGHT_RESOURCE_KINDS = ['FIRM', 'INVOICE', 'GROUP', 'CONSOLIDATION_SCOPE', 'EXTERNAL_PACK'] as const;
export type OversightTarget = { operation: string; resourceKind: typeof OVERSIGHT_RESOURCE_KINDS[number]; resourceId: string | null };
const UNAVAILABLE = 'oversight.audit-unavailable';
const guid = z.guid().toLowerCase();

/** The actor's session epoch as the source counts it: one more than the session cutoffs recorded for them. */
async function sessionEpoch(userId: string): Promise<bigint> {
  return BigInt(await db.identitySessionRevocation.count({ where: { userId } }) + 1);
}

/** Records the authorized disclosure, or returns the retained row for the same request. Throws when it cannot be kept. */
export async function recordOversightAccess(actor: StaffSessionActor, target: OversightTarget, requestId: string = uuidv7()): Promise<string> {
  const resourceId = target.resourceId === null ? null : guid.safeParse(target.resourceId);
  if (!guid.safeParse(requestId).success || target.operation.length < 1 || target.operation.length > 100 ||
      !OVERSIGHT_RESOURCE_KINDS.includes(target.resourceKind) || (target.resourceKind === 'FIRM') !== (resourceId === null) ||
      (resourceId && !resourceId.success))
    throw new UiError(503, UNAVAILABLE, 'Oversight access evidence could not be retained.');
  if (!await currentAdministrator(actor)) throw new UiError(403, 'scope.denied');
  const epoch = await sessionEpoch(actor.userId);
  const id = resourceId?.success ? resourceId.data : null;
  const key = requestId.toLowerCase();
  const prior = await db.administratorOversightAccessEvent.findUnique({ where: { firmId_requestId: { firmId: actor.firmId, requestId: key } } });
  if (prior) {
    if (prior.actorUserId === actor.userId && prior.sessionEpoch === epoch && prior.operation === target.operation &&
        prior.resourceKind === target.resourceKind && prior.resourceId === id) return prior.id;
    throw new UiError(409, 'idempotency.conflict', 'The access request identity conflicts with retained evidence.');
  }
  const row = await db.administratorOversightAccessEvent.create({ data: { id: uuidv7(), firmId: actor.firmId,
    actorUserId: actor.userId, sessionEpoch: epoch, requestId: key, operation: target.operation,
    resourceKind: target.resourceKind, resourceId: id, authorizedAt: new Date() } });
  return row.id;
}

const cursor = z.object({ before: z.iso.datetime({ offset: true }).optional(), beforeId: guid.optional() });

/** Source PageAsync: newest first, 25 to a page, keyset cursor on (authorizedAt, id). */
export async function oversightAccessPage(actor: StaffSessionActor, query: unknown) {
  const parsed = cursor.safeParse(query ?? {});
  if (!parsed.success || (parsed.data.before === undefined) !== (parsed.data.beforeId === undefined))
    throw new UiError(400, 'request.invalid', 'Invalid access-history cursor.');
  if (!await currentAdministrator(actor)) throw new UiError(403, 'scope.denied');
  const { before, beforeId } = parsed.data;
  const at = before ? new Date(before) : null;
  const rows = await db.administratorOversightAccessEvent.findMany({
    where: { firmId: actor.firmId, ...(at && beforeId ? { OR: [{ authorizedAt: { lt: at } }, { authorizedAt: at, id: { lt: beforeId } }] } : {}) },
    orderBy: [{ authorizedAt: 'desc' }, { id: 'desc' }], take: 26,
  });
  const visible = rows.slice(0, 25);
  if (!await currentAdministrator(actor)) throw new UiError(403, 'scope.denied');
  const last = visible.at(-1);
  return {
    items: visible.map(x => ({ id: x.id, actorUserId: x.actorUserId, sessionEpoch: x.sessionEpoch.toString(), requestId: x.requestId,
      operation: x.operation, resourceKind: x.resourceKind, resourceId: x.resourceId, authorizedAt: x.authorizedAt, outcome: x.outcome })),
    hasMore: rows.length > 25, before: last?.authorizedAt ?? null, beforeId: last?.id ?? null,
  };
}
