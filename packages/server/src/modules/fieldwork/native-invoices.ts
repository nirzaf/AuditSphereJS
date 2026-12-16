import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { NativeOperationalInvoiceDraft as Draft, Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { lockNativeClient, nativeInvoiceAccess } from './native-bookkeeping.js';
import { calculateNativeInvoiceDraft, decodeNativeInvoiceDraft, nativeInvoiceIntentPayload, projectNativeInvoiceLines,
  type InvoiceKind, type NativeInvoiceDraftInput } from './native-invoice-input.js';

type Tx = Prisma.TransactionClient;
type Scope = { firmId: string; clientId: string };
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const conflict = () => new UiError(400, 'idempotency.conflict');
const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(v => BigInt(v) <= 9223372036854775807n);
const pageQuery = z.strictObject({
  page: z.string().regex(/^(0|[1-9]\d{0,4})$/).default('0').transform(Number).refine(v => v <= 10000),
  pageSize: z.string().regex(/^[1-9]\d{0,2}$/).default('25').transform(Number).refine(v => v <= 100),
});
const snapshot = z.looseObject({
  version: z.string(), engineVersion: z.literal('native-invoice-line-net-v1'), currency: z.string(),
  profileId: z.guid(), profileRevision: z.literal('1'), chartVersionId: z.guid(),
  supplierName: z.string().min(1).optional(), taxTreatment: z.literal('NONE'),
  sourceReceiptId: z.null(), sourceReceiptHash: z.null(),
  lines: z.array(z.looseObject({ accountId: z.guid(), accountCode: z.string(), lineNumber: z.number().int(),
    net: z.string(), gross: z.string(), tax: z.literal('0.000000') })).min(1).max(100),
});

async function authorized(tx: Tx, actor: Actor, clientId: string) {
  await requireStaffSession(tx, actor);
  const auth = await nativeInvoiceAccess(tx, actor, clientId);
  if (!auth) throw deny();
  return auth;
}

const headState = {
  successors: { select: { id: true }, take: 1 },
  submissions: { select: { returned: { select: { id: true } } }, take: 1 },
} as const;

function detail(row: Draft, canRevise: boolean, maySubmit: boolean) {
  const saved = snapshot.safeParse(row.snapshot);
  if (!saved.success || saved.data.version !== (row.kind === 'SALES' ? 'client-sales-draft-v1' : 'client-purchase-invoice-v1') ||
      saved.data.profileId !== row.nativeProfileId || saved.data.chartVersionId !== row.chartVersionId ||
      saved.data.currency !== row.currency || row.status !== 'DRAFT' || row.revision < 1n || row.id === row.invoiceId ||
      (row.revision === 1n ? row.previousRevision !== null || row.previousRevisionId !== null :
        !row.previousRevisionId || row.previousRevision !== row.revision - 1n) ||
      !row.net.eq(row.gross)) throw blocked();
  const common = { nativeDraftOnly: true, id: row.id, invoiceId: row.invoiceId, clientId: row.clientId,
    periodId: row.periodId, commandId: row.commandId, revision: row.revision.toString(), previousRevisionId: row.previousRevisionId,
    canRevise, canSubmit: canRevise && maySubmit && row.gross.gt(0),
    createdByUserId: row.actorId, createdAt: row.createdAt.toISOString(), snapshotHash: row.snapshotHash,
    snapshot: row.snapshot, posted: false, issued: false };
  if (row.kind === 'SALES') return { ...common, status: row.status };
  if (row.kind !== 'PURCHASE' || !saved.data.supplierName) throw blocked();
  return { ...common, supplierId: row.partyId, voucherReference: row.reference,
    supplierInvoiceReference: row.sourceReference, state: row.status };
}

async function read<T>(actor: Actor, clientId: string,
  project: (tx: Tx, scope: Scope & { actorId: string; periodId: string }, active: boolean, maySubmit: boolean) => Promise<T>) {
  const view = await db.$transaction(async tx => {
    const access = await authorized(tx, actor, clientId);
    const data = await project(tx, { firmId: actor.firmId, clientId, actorId: actor.userId, periodId: access.period.id }, !!access.mandateId, access.maySubmit);
    return { access, data };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(view.access, await authorized(db, actor, clientId))) throw deny();
  return view.data;
}

// The current native scope is maker-only, including command recovery and list totals.
export function getNativeInvoice(actor: Actor, clientId: string, kind: InvoiceKind,
  key: { invoiceId: string } | { commandId: string }, query: unknown) {
  return read(actor, clientId, async (tx, scope, active, maySubmit) => {
    const filter = z.strictObject({ revision: revision.optional() }).safeParse(query);
    if (!filter.success || (filter.data.revision && (kind !== 'SALES' || 'commandId' in key))) throw invalid();
    const row = await tx.nativeOperationalInvoiceDraft.findFirst({ where: { ...scope, ...key, kind,
      ...(filter.data.revision ? { revision: BigInt(filter.data.revision) } : {}) }, orderBy: { revision: 'desc' },
      include: headState });
    if (!row && 'commandId' in key) throw new UiError(404, 'command.receipt-not-found');
    if (!row) throw deny();
    return detail(row, active && !row.successors.length && row.submissions.every(s => !!s.returned),
      maySubmit && !row.submissions.length);
  });
}

export function listNativePurchaseDrafts(actor: Actor, clientId: string, query: unknown) {
  return read(actor, clientId, async (tx, scope) => {
    const parsed = pageQuery.safeParse(query);
    if (!parsed.success) throw invalid();
    const { page, pageSize } = parsed.data;
    const drafts = await tx.nativeOperationalInvoiceDraft.findMany({ where: { ...scope, kind: 'PURCHASE', status: 'DRAFT', successors: { none: {} },
      submissions: { none: { returned: null } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: page * pageSize, take: pageSize + 1,
      select: { invoiceId: true, periodId: true, partyId: true, actorId: true, commandId: true,
        reference: true, sourceReference: true, revision: true, status: true, snapshot: true } });
    const rows = drafts.slice(0, pageSize).map(row => {
      const saved = snapshot.safeParse(row.snapshot);
      if (!saved.success || !saved.data.supplierName) throw blocked();
      return { invoiceId: row.invoiceId, periodId: row.periodId, supplierId: row.partyId, makerId: row.actorId,
        commandId: row.commandId, supplierName: saved.data.supplierName, voucherReference: row.reference,
        supplierInvoiceReference: row.sourceReference, revision: row.revision.toString(), state: row.status };
    });
    return { nativeDraftOnly: true, clientId, page, pageSize, hasMore: drafts.length > pageSize, rows };
  });
}

async function identity(tx: Tx, scope: Scope, input: NativeInvoiceDraftInput) {
  const party = await tx.nativeBookkeepingCounterparty.findFirst({
    where: { ...scope, id: input.kind === 'SALES' ? input.customerId : input.supplierId,
      role: { in: ['BOTH', input.kind === 'SALES' ? 'CUSTOMER' : 'SUPPLIER'] } },
    select: { id: true, amendments: { where: { decision: { is: { decision: 'APPROVE' } } },
      orderBy: { revision: 'desc' }, take: 1, select: { id: true, revision: true } } },
  });
  if (!party) throw deny();
  if (input.kind === 'SALES') {
    const seller = await tx.client.findFirst({ where: { firmId: scope.firmId, id: scope.clientId }, select: { legalName: true } });
    if (!seller?.legalName?.trim()) throw blocked();
  }
  const amendment = party.amendments[0];
  const effective = new Date(input.accountingDate);
  const charts = await tx.clientLedgerChart.findMany({ where: { ...scope, status: 'APPROVED',
    effectiveFrom: { lte: effective }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: effective } }] },
    take: 2, select: { id: true, publicationDigest: true, publishedAt: true, createdByUserId: true, publishedByUserId: true } });
  const chart = charts[0];
  if (charts.length !== 1 || !chart?.publicationDigest || !chart.publishedAt || chart.publishedAt > new Date() ||
      !chart.publishedByUserId || chart.publishedByUserId === chart.createdByUserId) throw blocked();
  const accounts = await tx.clientLedgerAccount.findMany({ where: { ...scope, chartId: chart.id, status: 'ACTIVE',
    isPosting: true, accountCode: { in: input.lines.map(l => l.accountCode) } },
    select: { id: true, accountCode: true, accountName: true, accountType: true }, take: 101 });
  return { pins: { chartVersionId: chart.id, chartPublicationDigest: chart.publicationDigest,
    partyRevision: amendment?.revision ?? 1n, partyAmendmentId: amendment?.id ?? null }, accounts };
}

export async function saveNativeInvoice(actor: Actor, clientId: string, kind: InvoiceKind, body: unknown) {
  const initial = await authorized(db, actor, clientId);
  const input = decodeNativeInvoiceDraft(kind, body);
  const calculation = calculateNativeInvoiceDraft(input);
  const payload = nativeInvoiceIntentPayload(input);
  const scope = { firmId: actor.firmId, clientId };
  const command = { ...scope, kind, actorId: actor.userId, commandId: input.commandId };
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const access = await authorized(tx, actor, clientId);
    const { period, mandateId, seat, profile } = access;
    if (!isDeepStrictEqual(initial, access)) throw deny();
    const expectedRevision = BigInt(input.expectedRevision);
    const [proof] = input.invoiceId
      ? await tx.$queryRaw<{ hash: string }[]>`SELECT public.native_operational_invoice_edit_intent(
        ${actor.firmId}::uuid,${clientId}::uuid,${actor.userId}::uuid,${kind}::text,${input.invoiceId}::uuid,
        ${expectedRevision}::bigint,${JSON.stringify(payload)}::jsonb) AS hash`
      : await tx.$queryRaw<{ hash: string }[]>`SELECT public.native_operational_invoice_intent(
        ${actor.firmId}::uuid,${clientId}::uuid,${actor.userId}::uuid,${kind}::text,${JSON.stringify(payload)}::jsonb) AS hash`;
    if (!proof?.hash) throw blocked();
    const prior = await tx.nativeOperationalInvoiceDraft.findFirst({ where: command, include: headState });
    if (prior) {
      if (prior.intentHash !== proof.hash) throw conflict();
      if (!isDeepStrictEqual(access, await authorized(tx, actor, clientId))) throw deny();
      return detail(prior, !!mandateId && !prior.successors.length && prior.submissions.every(s => !!s.returned),
        access.maySubmit && !prior.submissions.length);
    }
    if (period.id !== input.periodId) throw deny();
    if (!mandateId || input.currency !== period.currency ||
        input.accountingDate < uiDate(period.startDate) || input.accountingDate > uiDate(period.endDate)) throw blocked();
    const previous = input.invoiceId ? await tx.nativeOperationalInvoiceDraft.findFirst({ where: {
      ...scope, kind, invoiceId: input.invoiceId, actorId: actor.userId, periodId: period.id,
    }, orderBy: { revision: 'desc' }, select: { id: true, revision: true, reference: true, status: true,
      submissions: { where: { returned: null }, select: { id: true }, take: 1 } } }) : null;
    if (input.invoiceId) {
      if (!previous) throw deny();
      if (previous.revision !== expectedRevision || previous.status !== 'DRAFT') throw new UiError(400, 'revision.stale');
      if (previous.submissions.length) throw blocked();
      if (previous.reference !== payload.reference) throw new UiError(400, 'mapping.invalid');
    } else if (await tx.nativeOperationalInvoiceDraft.findFirst({
      where: { ...scope, kind, reference: payload.reference, revision: 1n }, select: { id: true },
    })) throw conflict();
    const { pins, accounts } = await identity(tx, scope, input);
    const expected = projectNativeInvoiceLines(input, calculation, accounts);
    const saved = await tx.nativeOperationalInvoiceDraft.create({ data: {
      ...command, ...payload, ...pins, id: randomUUID(), invoiceId: input.invoiceId ?? randomUUID(),
      previousRevisionId: previous?.id ?? null, previousRevision: previous?.revision ?? null, revision: expectedRevision + 1n,
      actorEpoch: BigInt(actor.generation), authorityEngagementId: seat, mandateId,
      nativeProfileId: profile.profileId, profileRevision: 1n, intentHash: proof.hash,
      documentDate: new Date(input.documentDate), accountingDate: new Date(input.accountingDate),
      supplyDate: new Date(input.supplyDate), dueDate: new Date(input.dueDate),
      receiptDate: payload.receiptDate ? new Date(payload.receiptDate) : null,
    } });
    // The SQL owner resolves account identities and independently computes the
    // exact decimal result; any disagreement aborts the whole retained command.
    const verified = snapshot.safeParse(saved.snapshot);
    if (!saved.net.eq(calculation.net) || !saved.gross.eq(calculation.gross) || !verified.success ||
        verified.data.lines.length !== expected.length || verified.data.lines.some((line, i) => {
          const wanted = expected[i];
          return !wanted || line.lineNumber !== wanted.lineNumber || line.accountId !== wanted.accountId ||
            line.accountCode !== wanted.accountCode || line.net !== line.gross ||
            line.net !== (kind === 'SALES' ? fixedAt(wanted.net, input.policy.decimalPlaces) : wanted.net);
        })) throw blocked();
    if (!isDeepStrictEqual(access, await authorized(tx, actor, clientId))) throw deny();
    return detail(saved, true, access.maySubmit);
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 });
}

function fixedAt(fixedSix: string, places: number) {
  const [integer, fraction] = fixedSix.split('.');
  return places === 0 ? integer : integer + '.' + fraction!.slice(0, places);
}
