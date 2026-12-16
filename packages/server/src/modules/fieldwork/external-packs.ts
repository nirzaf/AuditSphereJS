import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ExternalPack, ExternalPackDecision, Prisma } from '../../generated/prisma/client.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { uiDate, uiEngagementStatus, uiServiceRoute } from '../../platform/ui-scope.js';
import { UiError } from '../../platform/ui-errors.js';
import { parse, scoped, type Context } from './consolidation-workspace.js';

const denied = () => new UiError(403, 'scope.denied');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);
const stale = () => new UiError(409, 'generation.stale', 'Reload the current group perimeter and source pack.');
const conflict = () => new UiError(409, 'idempotency.conflict', 'Review the latest retained pack before resubmitting.');
const id = z.uuid().toLowerCase().refine(s => !s.startsWith('00000000-0000-0000-0000-000000000000'));
const text = (limit: number) => z.string().max(limit).trim().min(1);
const amount = z.string().regex(/^-?\d{1,13}(\.\d{1,6})?$/).transform(s => Decimal6.from(s).toString());
const date = z.iso.date().refine(s => !s.startsWith('0000-'));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const line = z.strictObject({ taxonomyCode: text(100), amount, currency, sourceLineReference: text(200) });
const retained = z.array(line.extend({ id })).min(1).max(500);
const review = z.strictObject({ expectedGroupRevision: z.int().positive(), reviewed: z.literal(true) });
const submission = review.extend({ clientId: id, engagementId: id, priorPackId: id.nullish(), periodStart: date, periodEnd: date,
  framework: text(100), reportingCurrency: currency, periodBasis: text(100), taxonomyVersion: text(100),
  mappingVersion: text(100), sourceReference: text(2000), rawSourceHash: hash, normalizedSourceDigest: hash,
  declaredSignedTotal: amount, compatibilityBridgeReference: z.string().max(2000).trim().nullish(),
  lines: z.array(line).min(1).max(500) }).refine(v => v.periodEnd >= v.periodStart && v.lines.every(l => l.currency === v.reportingCurrency));
type Line = z.infer<typeof line>;
type Tx = Prisma.TransactionClient;
type Summary = Omit<ExternalPack, 'lines'> & { decisions: ExternalPackDecision[]; pin: { id: string } | null; engagement: { client: { name: string } } };
const include = { decisions: true, pin: { select: { id: true } }, engagement: { select: { client: { select: { name: true } } } } } as const;
const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const compare = (a: Line, b: Line) => ordinal(a.sourceLineReference, b.sourceLineReference) ||
  ordinal(a.taxonomyCode, b.taxonomyCode) || ordinal(a.currency, b.currency) || ordinal(a.amount, b.amount);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function normalized(lines: Line[]) {
  return sha([...lines].sort(compare).map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference].join('|')).join('\n'));
}
const total = (lines: Line[]) => Decimal6.sum(lines.map(l => Decimal6.from(l.amount))).toString();

// Preserve the source normalized digest. Bind the envelope to actual fields and rows
// instead of the .NET iterator type name produced by the source string.Join overload.
function digest(p: Omit<ExternalPack, 'lines' | 'packDigest' | 'submittedAt' | 'id' | 'declaredSignedTotal'>,
  declared: string, lines: Line[]) {
  return sha(JSON.stringify(['external-pack-v1', p.firmId, p.groupId, p.scopeId, p.clientId, p.engagementId,
    p.priorPackId, p.version, uiDate(p.periodStart), uiDate(p.periodEnd), p.framework, p.reportingCurrency,
    p.periodBasis, p.taxonomyVersion, p.mappingVersion, p.sourceReference, p.rawSourceHash, p.normalizedSourceDigest,
    declared, p.compatibilityBridgeReference, p.bridgeRequired, p.submittedByUserId,
    [...lines].sort(compare).map(l => [l.taxonomyCode, l.amount, l.currency, l.sourceLineReference])]));
}

function verify(p: ExternalPack) {
  const parsed = retained.safeParse(p.lines);
  if (!parsed.success) throw stale();
  const lines = parsed.data;
  const declared = p.declaredSignedTotal.toFixed(6);
  if (lines.some(l => l.currency !== p.reportingCurrency) || total(lines) !== declared ||
    normalized(lines) !== p.normalizedSourceDigest || digest(p, declared, lines) !== p.packDigest) throw stale();
  return lines;
}
const current = (ctx: Context) => !ctx.scope.approval && ctx.scope.groupRevision === ctx.basis.currentGroupRevision;
function checkRevision(ctx: Context, expected: number) {
  if (!current(ctx) || ctx.scope.groupRevision !== expected) throw stale();
}
const eligible = (tx: Tx, ctx: Context, clientId: string) =>
  tx.consolidationMember.findFirst({ where: { ...ctx.window, clientId }, select: { id: true } });

export const submitPack = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  const input = parse(submission, body);
  checkRevision(ctx, input.expectedGroupRevision);
  const { clientId, engagementId, reportingCurrency, declaredSignedTotal, lines } = input;
  if (total(lines) !== declaredSignedTotal) throw new UiError(400, 'reconciliation.rejected', 'Declared total differs from the signed lines.');
  if (normalized(lines) !== input.normalizedSourceDigest) throw new UiError(400, 'mapping.invalid', 'The normalized source digest does not match the exact imported lines.');
  if (!await eligible(tx, ctx, clientId)) throw blocked('The external component entity is not in the approved perimeter.');
  if (!await tx.engagement.findFirst({ where: { id: engagementId, firmId: a.firmId, clientId }, select: { id: true } })) throw denied();
  if (reportingCurrency !== ctx.scope.reportingCurrency && (!ctx.scope.translationPolicyVersionId ||
    !await tx.currencyConfiguration.findFirst({ where: { id: ctx.scope.translationPolicyVersionId, firmId: a.firmId,
      functionalCurrency: reportingCurrency, approval: { isNot: null } } }))) throw blocked('Currency is outside the approved scope inputs.');
  const prior = await tx.externalPack.findFirst({ where: { scopeId, clientId }, orderBy: { version: 'desc' },
    select: { id: true, version: true, periodStart: true, periodEnd: true, periodBasis: true, decisions: true } });
  if (prior && prior.id !== input.priorPackId) throw conflict();
  if (input.priorPackId && (!prior || !prior.decisions.some(d => d.action === 'RETURN')))
    throw blocked('A resubmission must link to a returned external component pack.');
  const bridgeRequired = !!prior && (uiDate(prior.periodStart) !== input.periodStart || uiDate(prior.periodEnd) !== input.periodEnd ||
    prior.periodBasis !== input.periodBasis);
  if (bridgeRequired && !input.compatibilityBridgeReference) throw blocked('Document the changed reporting dates or basis before resubmission.');
  const data = { firmId: a.firmId, groupId: ctx.scope.groupId, scopeId, clientId, engagementId, submittedByUserId: a.userId,
    priorPackId: prior?.id ?? null, version: (prior?.version ?? 0) + 1, periodStart: new Date(input.periodStart),
    periodEnd: new Date(input.periodEnd), framework: input.framework, reportingCurrency, periodBasis: input.periodBasis,
    taxonomyVersion: input.taxonomyVersion, mappingVersion: input.mappingVersion, sourceReference: input.sourceReference,
    rawSourceHash: input.rawSourceHash, normalizedSourceDigest: input.normalizedSourceDigest, bridgeRequired,
    compatibilityBridgeReference: input.compatibilityBridgeReference ?? '' };
  const packDigest = digest(data, declaredSignedTotal, lines);
  const pack = await tx.externalPack.create({ data: { ...data, declaredSignedTotal, packDigest,
    lines: lines.map(l => ({ ...l, id: randomUUID() })) }, select: { id: true } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.pack.submitted',
    detail: { firmId: a.firmId, scopeId, packId: pack.id, version: data.version, packDigest } } });
  return { value: pack.id };
});

type Action = 'RECONCILE' | 'RETURN' | 'APPROVE';
export const decidePack = (a: Actor, scopeId: string, packId: string, action: Action, body: unknown) =>
  scoped(a, scopeId, true, async (tx, ctx) => {
    if (!ctx.access.manage) throw denied();
    const input = action === 'RECONCILE' ? parse(review.extend({ evidenceReference: text(2000) }), body)
      : action === 'RETURN' ? parse(review.extend({ reason: text(2000) }), body) : parse(review, body);
    const p = await tx.externalPack.findFirst({ where: { id: packId, scopeId, firmId: a.firmId }, include: { decisions: true } });
    if (!p) throw denied();
    checkRevision(ctx, input.expectedGroupRevision);
    if (p.submittedByUserId === a.userId) throw blocked('A separate reviewer is required.');
    if (!await eligible(tx, ctx, p.clientId)) throw blocked('Membership is unavailable.');
    if (p.decisions.some(d => d.action !== 'RECONCILE')) throw conflict();
    if (action === 'APPROVE' && !p.decisions.length) throw blocked('Independent reconciliation is required.');
    if (action === 'RECONCILE' && p.decisions.length) throw conflict();
    if (action !== 'RETURN') verify(p);
    const evidence = 'reason' in input ? input.reason : 'evidenceReference' in input ? input.evidenceReference : '';
    if (typeof evidence !== 'string') throw new UiError(400, 'mapping.invalid');
    await tx.externalPackDecision.create({ data: { packId, action, actorId: a.userId, evidence } });
    await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.pack.' + action.toLowerCase(),
      detail: { firmId: a.firmId, scopeId, packId, packDigest: p.packDigest } } });
    return { value: true };
  });

function summary(a: Actor, ctx: Context, p: Summary) {
  const reconciliation = p.decisions.find(d => d.action === 'RECONCILE');
  const approval = p.decisions.find(d => d.action === 'APPROVE');
  const returned = p.decisions.find(d => d.action === 'RETURN');
  const status = approval ? 'APPROVED' : returned ? 'RETURNED' : p.priorPackId ? 'RESUBMITTED' : 'SUBMITTED';
  const active = !approval && !returned;
  const canReturn = active && current(ctx) && ctx.access.manage && p.submittedByUserId !== a.userId;
  const currentBlockers = [];
  if (ctx.scope.approval) currentBlockers.push('Approved perimeter is frozen.'); else if (!current(ctx)) currentBlockers.push('The group perimeter changed; create a new scope version before continuing.');
  if (active && p.submittedByUserId === a.userId) currentBlockers.push('A user other than the submitter must reconcile, return or approve this pack.');
  if (returned) currentBlockers.push('This retained version was returned; resubmit it as a new linked version before review.');
  if (p.pin) currentBlockers.push('This entity already has a pinned component.'); else if (approval) currentBlockers.push('This pack is approved; pin it only if no component is already submitted for the entity.');
  if (!reconciliation) currentBlockers.push('Independent reconciliation evidence is required before approval or pinning.');
  const bridge = p.bridgeRequired && approval;
  return { id: p.id, clientId: p.clientId, clientLegalName: p.engagement.client.name, engagementId: p.engagementId,
    priorPackId: p.priorPackId, version: p.version, periodStart: uiDate(p.periodStart), periodEnd: uiDate(p.periodEnd),
    framework: p.framework, reportingCurrency: p.reportingCurrency, periodBasis: p.periodBasis,
    taxonomyVersion: p.taxonomyVersion, mappingVersion: p.mappingVersion, sourceReference: p.sourceReference,
    rawSourceHash: p.rawSourceHash, normalizedSourceDigest: p.normalizedSourceDigest, packDigest: p.packDigest,
    declaredSignedTotal: p.declaredSignedTotal.toFixed(6), reconciledSignedTotal: reconciliation ? p.declaredSignedTotal.toFixed(6) : '0',
    reconciliationStatus: reconciliation ? 'RECONCILED' : 'PENDING', reconciliationReference: reconciliation?.evidence ?? '',
    reconciledByUserId: reconciliation?.actorId ?? null, reconciledAt: reconciliation?.decidedAt ?? null,
    compatibilityBridgeReference: p.compatibilityBridgeReference,
    compatibilityBridgeStatus: bridge ? 'APPROVED' : p.bridgeRequired ? 'PENDING' : 'NONE',
    compatibilityBridgeApprovedByUserId: bridge ? bridge.actorId : null, compatibilityBridgeApprovedAt: bridge ? bridge.decidedAt : null,
    status, returnReason: returned?.evidence ?? '', submittedByUserId: p.submittedByUserId, submittedAt: p.submittedAt,
    returnedByUserId: returned?.actorId ?? null, returnedAt: returned?.decidedAt ?? null,
    approvedByUserId: approval?.actorId ?? null, approvedAt: approval?.decidedAt ?? null,
    canReconcile: canReturn && !reconciliation, canReturn, canApprove: canReturn && !!reconciliation, canPin: !!approval && !!reconciliation && !p.pin && current(ctx) && ctx.access.prepare, currentBlockers };
}

const bounded = (max: number) => z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive().max(max));
const page = bounded(1000000).default(1), size = bounded(100).default(25), search = z.string().max(100).trim().default('');
const catalogue = z.strictObject({ page, pageSize: size, clientPage: page, clientPageSize: size, clientSearch: search,
  engagementPage: page, engagementPageSize: size, engagementSearch: search, selectedClientId: id.optional(),
  selectedEngagementId: id.optional() });
const detail = z.strictObject({ linePage: bounded(500).default(1), linePageSize: bounded(100).default(100) });
const like = (term: string) => ({ contains: term.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const });

export const packDetail = (a: Actor, scopeId: string, packId: string, query: unknown) => scoped(a, scopeId, false, async (tx, ctx) => {
  const { linePage, linePageSize } = parse(detail, query);
  const pack = await tx.externalPack.findFirst({ where: { firmId: a.firmId, scopeId, id: packId }, include });
  if (!pack) throw denied();
  const lines = verify(pack).sort(compare);
  const skip = (linePage - 1) * linePageSize;
  return { ...ctx.basis, scopeStatus: ctx.scope.approval ? 'APPROVED' : 'DRAFT', currentUserId: a.userId, pack: summary(a, ctx, pack),
    lines: lines.slice(skip, skip + linePageSize), totalLineCount: lines.length, linePage, linePageSize,
    hasPreviousLines: linePage > 1, hasNextLines: skip + linePageSize < lines.length };
});

export const packPage = (a: Actor, scopeId: string, query: unknown) => scoped(a, scopeId, false, async (tx, ctx) => {
  const q = parse(catalogue, query);
  const { firmId } = a;
  const where = { firmId, scopeId };
  const totalCount = await tx.externalPack.count({ where });
  const packs = await tx.externalPack.findMany({ where, include, omit: { lines: true },
    orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize });
  const member = { firmId, consolidationMembers: { some: ctx.window } };
  const clientSelect = { id: true, name: true, consolidationMembers: { where: ctx.window,
    orderBy: { effectiveFrom: 'asc' }, take: 1, select: { effectiveFrom: true } } } as const;
  const clientWhere = { ...member, name: like(q.clientSearch) };
  const prepare = ctx.access.prepare;
  const clients = prepare ? await tx.client.findMany({ where: clientWhere, select: clientSelect, orderBy: { id: 'asc' },
    skip: (q.clientPage - 1) * q.clientPageSize, take: q.clientPageSize }) : [];
  const selected = prepare && q.selectedClientId && await tx.client.findFirst({ where: { ...member, id: q.selectedClientId }, select: clientSelect });
  const clientView = (c: typeof clients[number]) => ({ clientId: c.id, legalName: c.name,
    membershipEffectiveFrom: uiDate(c.consolidationMembers[0]!.effectiveFrom) });
  const engagement = { firmId, client: member, ...(q.selectedClientId && { clientId: q.selectedClientId }) };
  const select = { id: true, clientId: true, name: true, state: true, serviceRoute: true, periodStart: true, periodEnd: true };
  const states = q.engagementSearch && prepare ? await tx.engagement.findMany({ where: engagement, distinct: ['state'], select: { state: true } }) : [];
  const filter = like(q.engagementSearch);
  const engagementWhere = { ...engagement, ...(q.engagementSearch && { OR: [{ serviceRoute: filter },
    { serviceRoute: null, name: filter }, { state: { in: states.filter(s => uiEngagementStatus(s.state).toLowerCase()
      .includes(q.engagementSearch.toLowerCase())).map(s => s.state) } }] }) };
  const engagements = prepare ? await tx.engagement.findMany({ where: engagementWhere, select,
    orderBy: [{ clientId: 'asc' }, { periodEnd: 'desc' }, { id: 'asc' }],
    skip: (q.engagementPage - 1) * q.engagementPageSize, take: q.engagementPageSize }) : [];
  const resolved = prepare && q.selectedEngagementId && await tx.engagement.findFirst({ where: { ...engagement, id: q.selectedEngagementId }, select });
  const engagementView = (e: typeof engagements[number]) => ({ engagementId: e.id, clientId: e.clientId,
    serviceRoute: uiServiceRoute(e), periodStart: uiDate(e.periodStart), periodEnd: uiDate(e.periodEnd), status: uiEngagementStatus(e.state) });
  return { ...ctx.basis, scopeStatus: ctx.scope.approval ? 'APPROVED' : 'DRAFT', currentUserId: a.userId, reportingCurrency: ctx.scope.reportingCurrency,
    method: ctx.scope.method, canSubmitPack: current(ctx) && prepare, canReviewPacks: current(ctx) && ctx.access.manage,
    canPinApprovedPacks: current(ctx) && prepare, items: packs.map(p => summary(a, ctx, p)), page: q.page, pageSize: q.pageSize, totalCount,
    eligibleClients: clients.map(clientView), eligibleClientTotalCount: prepare ? await tx.client.count({ where: clientWhere }) : 0,
    eligibleClientPage: q.clientPage, eligibleClientPageSize: q.clientPageSize, clientSearch: q.clientSearch,
    resolvedClient: selected ? clientView(selected) : null, eligibleEngagements: engagements.map(engagementView),
    eligibleEngagementTotalCount: prepare ? await tx.engagement.count({ where: engagementWhere }) : 0,
    eligibleEngagementPage: q.engagementPage, eligibleEngagementPageSize: q.engagementPageSize, engagementSearch: q.engagementSearch,
    resolvedEngagement: resolved ? engagementView(resolved) : null };
});

const pinInput = review.extend({ externalComponentPackId: id, ownershipPercent: z.string().regex(/^0{0,17}100(\.0{1,6})?$/),
  controlMethod: z.string().toUpperCase().pipe(z.literal('CONTROLLED')) });

async function validatePin(tx: Tx, ctx: Context, p: ExternalPack & { decisions: ExternalPackDecision[] }) {
  if (!p.decisions.some(d => d.action === 'APPROVE') || !p.decisions.some(d => d.action === 'RECONCILE'))
    throw blocked('Only an approved and reconciled external pack can enter consolidation.');
  if (!await eligible(tx, ctx, p.clientId)) throw blocked('Membership is unavailable.');
  if (ctx.scope.translationPolicyVersionId) {
    const policy = await tx.currencyConfiguration.findFirst({ where: { id: ctx.scope.translationPolicyVersionId,
      firmId: p.firmId, approval: { isNot: null } }, select: { functionalCurrency: true, presentationCurrency: true } });
    if (!policy || ![policy.functionalCurrency, policy.presentationCurrency].includes(p.reportingCurrency)) throw stale();
  } else if (p.reportingCurrency !== ctx.scope.reportingCurrency) throw stale();
  verify(p);
}

export const pinPack = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  const input = parse(pinInput, body);
  checkRevision(ctx, input.expectedGroupRevision);
  const p = await tx.externalPack.findFirst({ where: { id: input.externalComponentPackId, scopeId, firmId: a.firmId },
    include: { decisions: true, pin: { select: { id: true } } } });
  if (!p) throw denied();
  if (p.pin) throw new UiError(409, 'idempotency.conflict');
  await validatePin(tx, ctx, p);
  const pin = await tx.componentPin.create({ data: { scopeId, clientId: p.clientId, packId: p.id,
    packageHash: p.packDigest, submittedByUserId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.component.pinned',
    detail: { firmId: a.firmId, scopeId, componentId: pin.id, packId: p.id, packageHash: p.packDigest } } });
  return { value: pin.id };
});

export const approvePin = (a: Actor, componentId: string) => scoped(a, async tx => {
  const pin = await tx.componentPin.findFirst({ where: { id: componentId, pack: { firmId: a.firmId } }, select: { scopeId: true } });
  if (!pin) throw denied();
  return pin.scopeId;
}, true, async (tx, ctx) => {
  if (!ctx.access.manage) throw denied();
  if (!current(ctx)) throw stale();
  const pin = await tx.componentPin.findFirst({ where: { id: componentId, scopeId: ctx.scope.id },
    include: { approval: true, pack: { include: { decisions: true } } } });
  if (!pin) throw denied();
  if (pin.approval) throw blocked('Only a submitted component can be approved.');
  if (pin.submittedByUserId === a.userId) throw blocked('The component preparer cannot approve the same submission.');
  if (pin.packageHash !== pin.pack.packDigest) throw stale();
  await validatePin(tx, ctx, pin.pack);
  await tx.pinApproval.create({ data: { componentId, actorId: a.userId } });
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.component.approved',
    detail: { firmId: a.firmId, scopeId: pin.scopeId, componentId, packId: pin.packId, packageHash: pin.packageHash } } });
  return { value: true };
});
