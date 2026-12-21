import { z } from 'zod';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { RETRYABLE_STATES, firmSafety, operationSchedule, workspaceWaits } from './operation-commands.js';

const statuses = ['PROVIDER_BLOCKED', 'DEAD_LETTER', 'AUTHORIZATION_BLOCKED', 'RESULT_UNCERTAIN'] as const;
const guid = z.guid().toLowerCase().refine(x => x !== '00000000-0000-0000-0000-000000000000');
const filter = z.object({
  state: z.enum(statuses).optional(), operationId: guid.optional(),
  pageSize: z.string().regex(/^(?:[1-9]|[1-4][0-9]|50)$/).optional(),
  cursor: z.string().max(1024).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();
const point = z.object({ id: guid, at: z.iso.datetime({ precision: 3 }) }).strict();
const position = z.object({ firmId: guid, state: z.enum(statuses).nullable(), upper: point, after: point.nullable() }).strict();
const invalid = () => new UiError(400, 'operations.invalid', 'Choose a supported unresolved state and page size from 1 to 50, or one exact operation ID.');
export function discoveryInput(firmId: string, raw: unknown) {
  const parsed = filter.safeParse(raw);
  if (!parsed.success) throw invalid();
  const { state = null, operationId = null, pageSize, cursor } = parsed.data;
  if (operationId && (state || cursor)) throw invalid();
  let anchor = null;
  if (cursor) {
    try { anchor = position.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); }
    catch { throw invalid(); }
    if (anchor.firmId !== firmId || anchor.state !== state) throw invalid();
  }
  return { state, operationId, anchor, size: Number(pageSize ?? 50) };
}

const select = { id: true, clientId: true, type: true, state: true, startedAt: true, updatedAt: true, attemptCount: true, errorCode: true, unknownCode: true,
  rearmedAt: true, providerRetryAt: true, cancellationDisposition: true } as const;
type Row = Prisma.BackgroundOperationGetPayload<{ select: typeof select }>;
const orderBy = [{ startedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.BackgroundOperationOrderByWithRelationInput[];
const authorization = ['AUTHORIZATION_DENIED', 'AUTHORIZATION_REVOKED', 'SCOPE_DENIED', 'workspace-provisioning-authority-changed'];
const provider = ['PROVIDER_BLOCKED', 'PROVIDER_UNAVAILABLE'];
const errors = [...authorization, ...provider];
function unresolved(state: typeof statuses[number] | null): Prisma.BackgroundOperationWhereInput {
  switch (state) {
    case 'RESULT_UNCERTAIN': return { state: 'UNKNOWN' };
    case 'AUTHORIZATION_BLOCKED': return { state: 'FAILED', errorCode: { in: authorization } };
    case 'PROVIDER_BLOCKED': return { state: 'FAILED', errorCode: { in: provider } };
    case 'DEAD_LETTER': return { state: 'FAILED', OR: [{ errorCode: null }, { errorCode: { notIn: errors } }] };
    default: return { state: { in: ['FAILED', 'UNKNOWN'] } };
  }
}
export function summary(row: Row, waits?: ReadonlyMap<string, Date>) {
  const code = row.state === 'UNKNOWN' ? row.unknownCode : row.errorCode;
  return { id: row.id, kind: row.type, ...operationSchedule(row, waits), attemptCount: row.attemptCount,
    errorCode: code && /^[A-Z0-9_.:-]{1,120}$/.test(code) ? code : null, cancellationDisposition: row.cancellationDisposition };
}
export async function operations(firmId: string) {
  const safety = await firmSafety(firmId);
  if (!safety) throw new UiError(403, 'scope.denied');
  const rows = await db.backgroundOperation.findMany({ where: { firmId }, select, orderBy, take: 50 });
  const waits = await workspaceWaits(db, firmId, rows, new Date());
  // Listing grants no authority: every re-arm still needs its own reviewed preview, assent and receipt.
  return { operatingMode: safety.operatingMode, retryableStates: [...RETRYABLE_STATES], operations: rows.map(row => summary(row, waits)) };
}
export async function discover(firmId: string, raw: unknown) {
  const { operationId, state, anchor, size } = discoveryInput(firmId, raw);
  const boundary = (p: z.infer<typeof point>, inclusive: boolean) => ({
    OR: [{ startedAt: { lt: new Date(p.at) } }, { startedAt: new Date(p.at), id: inclusive ? { lte: p.id } : { lt: p.id } }],
  });
  const rows = await db.backgroundOperation.findMany({
    where: operationId ? { firmId, id: operationId } : { firmId, ...unresolved(state),
      AND: anchor ? [boundary(anchor.upper, true), ...(anchor.after ? [boundary(anchor.after, false)] : [])] : [] },
    orderBy, select, take: size + 1,
  });
  if (operationId && !rows.length) throw new UiError(403, 'scope.denied');
  const more = rows.length > size;
  if (more) rows.pop();
  const waits = await workspaceWaits(db, firmId, rows, new Date());
  const edge = (row: Row) => ({ id: row.id, at: row.startedAt.toISOString() });
  const upper = anchor?.upper ?? (rows[0] ? edge(rows[0]) : null);
  const encode = (after: ReturnType<typeof edge> | null) =>
    Buffer.from(JSON.stringify({ firmId, state, upper, after })).toString('base64url');
  return { state, operationId, operations: rows.map(row => ({ ...summary(row, waits), createdAt: row.startedAt })),
    nextCursor: more ? encode(edge(rows[rows.length - 1]!)) : null, firstPageCursor: upper && !operationId ? encode(null) : null };
}
