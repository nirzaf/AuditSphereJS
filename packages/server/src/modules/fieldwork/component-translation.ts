import { z } from 'zod';
import { replayTranslation, translatePack, translationChoices, translationInput as request } from './component-translation-evidence.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { parse, scoped, type Context } from './consolidation-workspace.js';

const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const denied = () => new UiError(403, 'scope.denied');
const expected = z.strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true) });
const stale = () => new UiError(409, 'generation.stale', 'Reload the exact component translation before continuing.');
type Tx = Prisma.TransactionClient;

async function approvedSource(tx: Tx, ctx: Context, actor: Actor, componentId: string) {
  const scopeId = ctx.scope.id;
  if (!ctx.access.prepare) throw denied();
  const { scope } = ctx;
  const pin = await tx.componentPin.findFirst({ where: { id: componentId, scopeId },
    include: { approval: true, pack: { include: { decisions: true } } } });
  if (!pin) throw denied();
  const pack = pin.pack;
  if (!pin.approval || !pack || !pack.decisions.some(d => d.action === 'APPROVE') ||
    !pack.decisions.some(d => d.action === 'RECONCILE'))
    throw blocked('An independently approved external component is required.');
  if (scope.approval || scope.groupRevision !== ctx.basis.currentGroupRevision ||
    pin.packageHash !== pack.packDigest || pack.scopeId !== scopeId || pack.clientId !== pin.clientId ||
    pack.firmId !== actor.firmId) throw new UiError(409, 'generation.stale');
  return pack;
}

async function calculate(tx: Tx, ctx: Context, actor: Actor, componentId: string, input: unknown) {
  const pack = await approvedSource(tx, ctx, actor, componentId);
  const body = parse(request, input);
  if (ctx.scope.groupRevision !== body.expectedGroupRevision || pack.packDigest !== body.expectedPackDigest) throw stale();
  return translatePack(tx, ctx.scope, componentId, pack, body);
}

export const previewComponentTranslation = (actor: Actor, scopeId: string, componentId: string, input: unknown) =>
  scoped(actor, scopeId, false, async (tx, ctx) => {
    const { result, digest } = await calculate(tx, ctx, actor, componentId, input);
    return { status: 'PREVIEW', result, digest };
  });

export const submitComponentTranslation = (actor: Actor, scopeId: string, componentId: string, input: unknown) =>
  scoped(actor, scopeId, true, async (tx, ctx) => {
    if (!ctx.access.prepare) throw denied();
    const { expectedDigest, reviewed, ...data } = parse(request.extend(expected.shape), input);
    const { resultJson, digest } = await calculate(tx, ctx, actor, componentId, data);
    if (digest !== expectedDigest) throw stale();
    const existing = await tx.componentTranslation.findUnique({ where: { componentId } });
    if (existing) {
      if (existing.createdByUserId !== actor.userId || existing.resultJson !== resultJson) throw stale();
    } else {
      await tx.componentTranslation.create({ data: { componentId, digest, resultJson, createdByUserId: actor.userId } });
      await tx.securityEvent.create({ data: { actorId: actor.userId, action: 'consolidation.translation.submitted',
        detail: { firmId: actor.firmId, scopeId, componentId, digest, reviewed } } });
    }
    return { value: digest };
  });

async function retained(tx: Tx, scopeId: string, componentId: string) {
  return tx.componentTranslation.findFirst({ where: { componentId, pinApproval: { component: { scopeId } } },
    include: { approval: true } });
}

export const readComponentTranslation = (actor: Actor, scopeId: string, componentId: string, workspace = false) =>
  scoped(actor, scopeId, false, async (tx, ctx) => {
    const row = await retained(tx, scopeId, componentId);
    if (!row) {
      if (!workspace) throw denied();
      const pack = await approvedSource(tx, ctx, actor, componentId);
      return { componentId, ...await translationChoices(tx, ctx.scope, componentId, pack) };
    }
    return { status: row.approval ? 'APPROVED' : 'SUBMITTED', digest: row.digest, result: JSON.parse(row.resultJson) as unknown,
      createdAt: row.createdAt, createdByUserId: row.createdByUserId, approvedAt: row.approval?.approvedAt ?? null,
      approvedByUserId: row.approval?.actorId ?? null, canApprove: ctx.access.manage && !ctx.scope.approval &&
        ctx.scope.groupRevision === ctx.basis.currentGroupRevision && !row.approval && row.createdByUserId !== actor.userId };
  });

export const approveComponentTranslation = (actor: Actor, scopeId: string, componentId: string, input: unknown) =>
  scoped(actor, scopeId, true, async (tx, ctx) => {
    if (!ctx.access.manage) throw denied();
    const { expectedDigest } = parse(expected, input);
    const row = await retained(tx, scopeId, componentId);
    if (!row) throw denied();
    if (row.createdByUserId === actor.userId || row.approval)
      throw blocked('A submitted translation prepared by another user is required.');
    if (row.digest !== expectedDigest) throw stale();
    if (ctx.scope.approval || ctx.scope.groupRevision !== ctx.basis.currentGroupRevision) throw stale();
    const pin = await tx.componentPin.findUniqueOrThrow({ where: { id: componentId }, include: { pack: { include: { decisions: true } } } });
    if (!pin.pack || pin.packageHash !== pin.pack.packDigest || pin.clientId !== pin.pack.clientId ||
      !pin.pack.decisions.some(d => d.action === 'APPROVE') || !pin.pack.decisions.some(d => d.action === 'RECONCILE')) throw stale();
    await replayTranslation(tx, ctx.scope, pin.pack, row);
    await tx.translationReview.create({ data: { componentId, actorId: actor.userId, digest: row.digest } });
    await tx.securityEvent.create({ data: { actorId: actor.userId, action: 'consolidation.translation.approved',
      detail: { firmId: actor.firmId, scopeId, componentId, digest: row.digest } } });
    return { value: row.digest };
  });
