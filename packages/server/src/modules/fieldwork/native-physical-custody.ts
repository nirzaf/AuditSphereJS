import { randomUUID } from 'node:crypto';
import { readPhysicalAssociations } from './native-physical-link.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { planningCapability, type Scope } from '../../platform/authorization.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionAuthority, completionWrite, conflict, denied,
  type CompletionActor as Actor, type CompletionAuthority as Context, type CompletionTx as Tx } from './completion-authority.js';

const invalid = () => new UiError(400, 'request.invalid');
const stale = () => new UiError(409, 'revision.stale', 'Review the current recorded location before moving this item.');
const guid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i)
  .toLowerCase().refine(s => s !== '00000000-0000-0000-0000-000000000000');
const text = (max: number) => z.string().max(max).refine(s => !/\p{Cs}/u.test(s) &&
  Array.from(s).every(c => c === '\n' || c === '\r' || c === '\t' || !/\p{Cc}/u.test(c))).pipe(z.string().trim().min(1));
const register = z.strictObject({ fileIndex: z.string().trim().regex(/^[ -~]{1,40}$/).toUpperCase(),
  boxReference: text(40), description: text(4000), location: text(500) });
const move = z.strictObject({ toLocation: text(500), reviewed: z.literal(true),
  expectedRevision: z.string().regex(/^[1-9]\d{0,18}$/).transform(BigInt).refine(x => x < 9223372036854775807n) });
const paging = z.strictObject({ page: z.string().regex(/^(0|[1-9]\d{0,5})$/).transform(Number)
  .pipe(z.number().max(100000)).optional() });
const pageSize = 25;

function parse<T>(schema: z.ZodType<T>, raw: unknown) {
  const result = schema.safeParse(raw);
  if (!result.success) throw invalid();
  return result.data;
}

const identity = (actor: Actor, ctx: Context) => ({ ...ctx.scope, activationId: ctx.activationId,
  engagementVersion: ctx.engagementVersion, inputGeneration: ctx.inputGeneration, actorEpoch: BigInt(actor.generation) });
const allowed = (tx: Tx, actor: Actor, ctx: Context) =>
  ctx.prepare && planningCapability(tx, actor.userId, 'NATIVE_PHYSICAL_CUSTODY', ctx.scope);

export async function planningPhysicalCustody(tx: Tx, actor: Actor, scope: Scope) {
  if (!await planningCapability(tx, actor.userId, 'NATIVE_PHYSICAL_CUSTODY', scope)) return false;
  try {
    const ctx = await completionAuthority(tx, actor, scope.engagementId);
    return ctx.prepare && ctx.scope.clientId === scope.clientId && ctx.scope.firmId === scope.firmId;
  } catch (error) {
    if (error instanceof UiError && [403,409].includes(error.getStatus())) return false;
    throw error;
  }
}

const itemSelect = {
  id: true, fileIndex: true, boxReference: true, description: true, createdAt: true, createdByUserId: true,
  movements: { orderBy: { revision: 'desc' }, select: { revision: true, toLocation: true }, take: 1 },
} as const;
type Item = { id: string; fileIndex: string; boxReference: string; description: string; createdAt: Date;
  createdByUserId: string; movements: { revision: bigint; toLocation: string }[] };

function current({ movements: [head], ...item }: Item) {
  if (!head || head.revision < 1n) throw blocked('The current custody record is incomplete.');
  return { ...item, createdAt: item.createdAt.toISOString(), location: head.toLocation, revision: String(head.revision) };
}

async function fresh<T>(actor: Actor, key: string, raw: unknown, project: (tx: Tx, ctx: Context, page: number) => Promise<T>) {
  const engagementId = parse(guid, key), { page = 0 } = parse(paging, raw);
  const snapshot = () => db.$transaction(async tx => {
    const ctx = await completionAuthority(tx, actor, engagementId);
    if (!await allowed(tx, actor, ctx)) throw denied();
    return { basis: ctx.basis, data: { nativePhysicalCustodyOnly: true, engagementId, page, canManage: !ctx.obstacle,
      ...await project(tx, ctx, page) } };
  }, { isolationLevel: 'RepeatableRead' });
  const first = await snapshot();
  if (!isDeepStrictEqual(first, await snapshot())) throw stale();
  return first.data;
}

export function physicalItems(actor: Actor, key: string, raw: unknown) {
  return fresh(actor, key, raw, async (tx, ctx, page) => {
    const records = await tx.nativePhysicalItem.findMany({
      where: { ...ctx.scope, activationId: ctx.activationId }, select: itemSelect, skip: page * pageSize, take: pageSize + 1,
      orderBy: [{ fileIndex: 'asc' }, { id: 'asc' }],
    });
    return { items: records.slice(0, pageSize).map(current), hasMore: records.length > pageSize };
  });
}

export function physicalHistory(actor: Actor, key: string, itemKey: string, raw: unknown) {
  const itemId = parse(guid, itemKey);
  return fresh(actor, key, raw, async (tx, ctx, page) => {
    const where = { ...ctx.scope, activationId: ctx.activationId };
    const row = await tx.nativePhysicalItem.findFirst({ where: { ...where, id: itemId }, select: itemSelect });
    if (!row) throw denied();
    const item = current(row);
    const records = await tx.nativePhysicalMovement.findMany({
      where: { ...where, itemId }, orderBy: { revision: 'desc' }, skip: page * pageSize, take: pageSize + 1,
      select: { id: true, revision: true, fromLocation: true, toLocation: true, movedByUserId: true, movedAt: true, reason: true },
    });
    const top = BigInt(item.revision) - BigInt(page * pageSize);
    if (records.length !== Number(top < 0n ? 0n : top > BigInt(pageSize + 1) ? BigInt(pageSize + 1) : top) || records.some((movement, i) => movement.revision !== top - BigInt(i) ||
      (i > 0 && records[i-1].fromLocation !== movement.toLocation) ||
      (movement.fromLocation === null) !== (movement.revision === 1n)) ||
      (page === 0 && records[0]?.toLocation !== item.location)) throw blocked('Custody history is incomplete.');
    const links=page===0?await readPhysicalAssociations(tx,actor,ctx,itemId):{};
    return { ...links, item, hasMore: records.length > pageSize, movements: records.slice(0, pageSize).map(entry => ({
      ...entry, revision: String(entry.revision), movedAt: entry.movedAt.toISOString(),
    })) };
  });
}

export function registerPhysicalItem(actor: Actor, key: string, raw: unknown) {
  const engagementId = parse(guid, key), { fileIndex, boxReference, description, location } = parse(register, raw);
  return completionWrite(actor, engagementId, async (tx, ctx) => {
    if (!await allowed(tx, actor, ctx)) throw denied();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    if (await tx.nativePhysicalItem.findFirst({ where: { ...ctx.scope, fileIndex }, select: { id: true } })) throw conflict();
    const item = await tx.nativePhysicalItem.create({
      data: { id: randomUUID(), ...identity(actor, ctx), createdByUserId: actor.userId, fileIndex, boxReference, description,
        initialLocation: location },
      select: { id: true },
    });
    const origin = await tx.nativePhysicalMovement.findFirst({
      where: { ...ctx.scope, itemId: item.id, revision: 1n, activationId: ctx.activationId },
      select: { fromLocation: true, toLocation: true, movedByUserId: true },
    });
    if (!origin || origin.fromLocation !== null || origin.toLocation !== location || origin.movedByUserId !== actor.userId)
      throw blocked('Registration needs its initial custody record.');
    return item.id;
  });
}

export async function movePhysicalItem(actor: Actor, key: string, raw: unknown) {
  if (!actor.staff) throw denied();
  const itemId = parse(guid, key), { toLocation, expectedRevision } = parse(move, raw);
  const match = await db.nativePhysicalItem.findFirst({
    where: { firmId: actor.firmId, id: itemId, engagement: { memberships: { some: { userId: actor.userId } } } },
    select: { engagementId: true },
  });
  if (!match) throw denied();
  return completionWrite(actor, match.engagementId, async (tx, ctx) => {
    if (!await allowed(tx, actor, ctx)) throw denied();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    const row = await tx.nativePhysicalItem.findFirst({
      where: { ...ctx.scope, activationId: ctx.activationId, id: itemId }, select: itemSelect,
    });
    if (!row) throw denied();
    const head = current(row);
    if (head.revision !== String(expectedRevision)) throw stale();
    if (head.location === toLocation) throw invalid();
    await tx.nativePhysicalMovement.create({
      data: { id: randomUUID(), ...identity(actor, ctx), itemId, movedByUserId: actor.userId, action: 'MOVE',
        expectedRevision, fromLocation: head.location, toLocation },
      select: { id: true },
    });
    return true;
  });
}
