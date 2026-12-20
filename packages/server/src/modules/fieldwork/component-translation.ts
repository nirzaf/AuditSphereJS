import { createHash } from 'node:crypto';
import { z } from 'zod';
import { componentBridge } from './component-bridge.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { parse, scoped, type Context } from './consolidation-workspace.js';
import { translationObservation } from './consolidation-translation.js';
import { verify } from './pack-integrity.js';

const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const denied = () => new UiError(403, 'scope.denied');
const day = (date: Date) => date.toISOString().slice(0, 10);
const request = z.strictObject({
  expectedGroupRevision: z.int().positive(),
  expectedPackDigest: z.string().regex(/^[a-f0-9]{64}$/),
  selections: z.array(z.strictObject({
    lineId: z.uuid().toLowerCase(),
    rateDate: z.iso.date().refine(s => !s.startsWith('0000-')),
    evidence: z.string().max(2000).trim().min(1),
  })).max(500),
});

const expected = z.strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true) });
const stale = () => new UiError(409, 'generation.stale', 'Reload the exact component translation before continuing.');
type Tx = Prisma.TransactionClient;

async function calculate(tx: Tx, ctx: Context, actor: Actor, componentId: string, input: unknown) {
  const scopeId = ctx.scope.id;
  if (!ctx.access.prepare) throw denied();
  const { scope } = ctx;
  const body = parse(request, input);
  const pin = await tx.componentPin.findFirst({ where: { id: componentId, scopeId },
    include: { approval: true, pack: { include: { decisions: true } } } });
  if (!pin) throw denied();
  const pack = pin.pack;
  if (!pin.approval || !pack || !pack.decisions.some(d => d.action === 'APPROVE') ||
    !pack.decisions.some(d => d.action === 'RECONCILE'))
    throw blocked('An independently approved external component is required.');
  if (scope.approval || scope.groupRevision !== body.expectedGroupRevision ||
    scope.groupRevision !== ctx.basis.currentGroupRevision || pack.packDigest !== body.expectedPackDigest ||
    pin.packageHash !== pack.packDigest || pack.scopeId !== scopeId || pack.clientId !== pin.clientId ||
    pack.firmId !== actor.firmId) throw new UiError(409, 'generation.stale');
  if (scope.method !== 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1' || scope.openingBasis !== 'INITIAL_CONSOLIDATION' ||
    scope.translationRateType !== 'CLOSING' || scope.translationRateDate?.getTime() !== scope.period.endDate.getTime() ||
    !scope.exchangeRateSetVersionId || !scope.translationPolicyVersionId || pack.reportingCurrency === scope.reportingCurrency)
    throw blocked('Preview requires initial foreign consolidation with a period-end closing rate.');
  const basis = await translationObservation(tx, scope);
  if (basis.blocker || !basis.observationId) throw blocked(basis.blocker ?? 'Missing closing observation.');
  const source = verify(pack);
  const taxonomy = z.uuid().safeParse(pack.taxonomyVersion);
  if (!taxonomy.success) throw blocked('Pin an approved taxonomy version ID in the external pack.');
  const sections = await tx.taxonomyLine.findMany({ where: { taxonomyVersionId: taxonomy.data,
    taxonomyVersion: { firmId: actor.firmId, status: 'APPROVED' }, code: { in: source.map(l => l.taxonomyCode) } },
    select: { code: true, statementSection: true } });
  const rates = await tx.currencyObservation.findMany({ where: { configurationId: scope.exchangeRateSetVersionId,
    fromCurrency: pack.reportingCurrency, toCurrency: scope.reportingCurrency,
    rateDate: { in: [scope.period.endDate, ...body.selections.map(s => new Date(s.rateDate))] } } });
  const closing = rates.find(r => r.id === basis.observationId);
  if (!closing) throw blocked('The component currency must match the approved policy.');
  const result = { version: 'INITIAL_EXTERNAL_TRANSLATION_V1', scopeId, componentId, groupRevision: scope.groupRevision,
    packId: pack.id, packDigest: pack.packDigest, taxonomyVersion: pack.taxonomyVersion, mappingVersion: pack.mappingVersion,
    policyId: scope.translationPolicyVersionId, setId: scope.exchangeRateSetVersionId,
    fromCurrency: pack.reportingCurrency, toCurrency: scope.reportingCurrency, closingObservationId: closing.id,
    closingRate: closing.rate.toFixed(6), closingDate: day(closing.rateDate),
    ...componentBridge(source, new Map(sections.map(s => [s.code, s.statementSection])), closing, rates,
      body.selections, day(scope.period.startDate)) };
  const resultJson = JSON.stringify(result);
  return { result, resultJson, digest: createHash('sha256').update(resultJson).digest('hex') };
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
  const row = await tx.componentTranslation.findFirst({ where: { componentId, pinApproval: { component: { scopeId } } },
    include: { approval: true } });
  if (!row) throw denied();
  return row;
}

export const readComponentTranslation = (actor: Actor, scopeId: string, componentId: string) =>
  scoped(actor, scopeId, false, async (tx, ctx) => {
    const row = await retained(tx, scopeId, componentId);
    return { status: row.approval ? 'APPROVED' : 'SUBMITTED', digest: row.digest, result: JSON.parse(row.resultJson) as unknown,
      createdAt: row.createdAt, createdByUserId: row.createdByUserId, approvedAt: row.approval?.approvedAt ?? null,
      approvedByUserId: row.approval?.actorId ?? null, canApprove: ctx.access.manage && !ctx.scope.approval &&
        ctx.scope.groupRevision === ctx.basis.currentGroupRevision && !row.approval && row.createdByUserId !== actor.userId };
  });

const saved = z.object({ groupRevision: z.int(), packDigest: z.string(),
  lines: z.array(z.object({ id: z.uuid(), rateDate: z.iso.date(), evidence: z.string().nullable() })).max(500) });

export const approveComponentTranslation = (actor: Actor, scopeId: string, componentId: string, input: unknown) =>
  scoped(actor, scopeId, true, async (tx, ctx) => {
    if (!ctx.access.manage) throw denied();
    const { expectedDigest } = parse(expected, input);
    const row = await retained(tx, scopeId, componentId);
    if (row.createdByUserId === actor.userId || row.approval)
      throw blocked('A submitted translation prepared by another user is required.');
    if (row.digest !== expectedDigest) throw stale();
    const stored = parse(saved, JSON.parse(row.resultJson));
    const rebuilt = await calculate(tx, ctx, actor, componentId, {
      expectedGroupRevision: stored.groupRevision, expectedPackDigest: stored.packDigest,
      selections: stored.lines.flatMap(l => l.evidence === null ? [] :
        [{ lineId: l.id, rateDate: l.rateDate, evidence: l.evidence }]),
    });
    if (rebuilt.digest !== row.digest || rebuilt.resultJson !== row.resultJson) throw stale();
    await tx.translationReview.create({ data: { componentId, actorId: actor.userId, digest: row.digest } });
    await tx.securityEvent.create({ data: { actorId: actor.userId, action: 'consolidation.translation.approved',
      detail: { firmId: actor.firmId, scopeId, componentId, digest: row.digest } } });
    return { value: row.digest };
  });
