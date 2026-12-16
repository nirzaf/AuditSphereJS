import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { lockNativeClient, nativeInvoiceAccess, nativeInvoiceReviewAccess } from './native-bookkeeping.js';
import type { InvoiceKind } from './native-invoice-input.js';

type Tx = Prisma.TransactionClient;
type Action = 'SUBMIT' | 'REVIEW';
type Scope = { firmId: string; clientId: string; kind: InvoiceKind; actorId: string };
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'request.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const stale = () => new UiError(400, 'revision.stale');
const conflict = () => new UiError(400, 'idempotency.conflict');
const id = z.guid().refine(v => v !== '00000000-0000-0000-0000-000000000000').transform(v => v.toLowerCase());
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const reasonText = z.string().trim().max(2000).refine(v => !v.includes('\0'));
const requiredText = reasonText.refine(v => v.length > 0);
const expected = z.string().regex(/^[1-9]\d{0,18}$/).refine(v => BigInt(v) <= 9223372036854775807n).transform(BigInt);
const common = { commandId: id, expectedDraftRevision: expected, previewDigest: z.union([z.literal(''),sha]), reviewed: z.boolean() };
const sales = z.strictObject({ ...common, receivableRoleId: id, noTaxReason: reasonText, sourceReceiptId: z.null(), sourceBasis: requiredText });
const purchase = z.strictObject({ ...common, payableRoleId: id });
const review = z.strictObject({ commandId: id, submissionId: id, decision: z.enum(['RETURN','APPROVE']),
  reason: requiredText, previewDigest: sha, reviewed: z.literal(true) });
const purchaseReview = review.extend({ duplicateResolutionReason: reasonText });
const proof = z.looseObject({ invoiceId: id, digest: sha, manifest: z.looseObject({ draftId: id, draftHash: sha }) });

function submissionInput(kind: InvoiceKind, body: unknown, execute: boolean) {
  const parsed = (kind === 'SALES' ? sales : purchase).safeParse(body);
  if (!parsed.success) throw invalid();
  const v = parsed.data;
  if (v.reviewed !== execute || !!v.previewDigest !== execute) throw invalid();
  return { commandId: v.commandId, draftRevision: v.expectedDraftRevision, previewDigest: v.previewDigest,
    ...('receivableRoleId' in v
      ? { controlRoleId: v.receivableRoleId, noTaxReason: v.noTaxReason, sourceBasis: v.sourceBasis }
      : { controlRoleId: v.payableRoleId, noTaxReason: '', sourceBasis: '' }) };
}

function reviewInput(kind: InvoiceKind, body: unknown) {
  const parsed = (kind === 'SALES' ? review : purchaseReview).safeParse(body);
  if (!parsed.success) throw invalid();
  const v = parsed.data;
  if (v.decision !== 'RETURN') throw blocked();
  return { commandId: v.commandId, submissionId: v.submissionId, previewDigest: v.previewDigest,
    reason: v.reason, duplicateResolutionReason: 'duplicateResolutionReason' in v ? String(v.duplicateResolutionReason) : '' };
}

// Never expose adapter diagnostics or evidence contents to an HTTP caller.
function translate(error: unknown): never {
  if (error instanceof UiError) throw error;
  const e = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } };
  switch (e?.meta?.driverAdapterError?.cause?.originalCode ?? e?.meta?.code ?? e?.code) {
    case '42501': throw deny();
    case '40001': case 'P2034': throw stale();
    case '23514': throw blocked();
    case '22023': throw new UiError(400, 'mapping.invalid');
    case '23505': case 'P2002': throw conflict();
    default: throw error;
  }
}

async function authority(tx: Tx, actor: Actor, clientId: string, action: Action) {
  await requireStaffSession(tx, actor);
  const access = action === 'SUBMIT' ? await nativeInvoiceAccess(tx, actor, clientId) :
    await nativeInvoiceReviewAccess(tx, actor, clientId);
  if (!access || (action === 'SUBMIT' && !('maySubmit' in access && access.maySubmit))) throw deny();
  return { seat: access.seat, periodId: access.period.id, mandateId: access.mandateId, epoch: BigInt(actor.generation) };
}
type Authority = Awaited<ReturnType<typeof authority>>;
const scope = (actor: Actor, clientId: string, kind: InvoiceKind) =>
  ({ firmId: actor.firmId, clientId, actorId: actor.userId, kind });

async function read<T>(actor: Actor, clientId: string, kind: InvoiceKind, action: Action,
  run: (tx: Tx, s: Scope, access: Authority) => Promise<T>) {
  const view = await db.$transaction(async tx => {
    const access = await authority(tx, actor, clientId, action);
    return { access, data: await run(tx, scope(actor, clientId, kind), access) };
  }, { isolationLevel: 'RepeatableRead' }).catch(translate);
  if (!isDeepStrictEqual(view.access, await authority(db, actor, clientId, action))) throw deny();
  return view.data;
}

async function write<T>(actor: Actor, clientId: string, kind: InvoiceKind, action: Action,
  run: (tx: Tx, s: Scope, access: Authority) => Promise<T>) {
  const initial = await authority(db, actor, clientId, action);
  return db.$transaction(async tx => {
    // Serialize before command lookup, including same-key replays. The same
    // mutex guards mandate, draft, chart, role and counterparty changes.
    await lockNativeClient(tx, actor, clientId);
    const access = await authority(tx, actor, clientId, action);
    if (!isDeepStrictEqual(initial, access)) throw deny();
    const result = await run(tx, scope(actor, clientId, kind), access);
    if (!isDeepStrictEqual(access, await authority(tx, actor, clientId, action))) throw deny();
    return result;
  }, { isolationLevel: 'ReadCommitted', timeout: 30000 }).catch(translate);
}

async function makerPreview(tx: Tx, s: Scope, a: Authority, invoiceId: string, input: ReturnType<typeof submissionInput>) {
  if (!a.mandateId) throw blocked();
  const [row] = await tx.$queryRaw<{ value: unknown }[]>`SELECT public.native_operational_invoice_submit_preview(
    ${s.firmId}::uuid,${s.clientId}::uuid,${invoiceId}::uuid,${s.kind}::text,${s.actorId}::uuid,${a.epoch}::bigint,
    ${input.draftRevision}::bigint,${input.controlRoleId}::uuid,${input.noTaxReason}::text,${input.sourceBasis}::text) AS value`;
  const checked = proof.safeParse(row?.value);
  if (!checked.success || checked.data.invoiceId !== invoiceId) throw blocked();
  return { ...checked.data, nativeReturnOnly: true, makerId: s.actorId, clientId: s.clientId, periodId: a.periodId };
}

async function reviewerPreview(tx: Tx, s: Scope, a: Authority, submissionId: string) {
  if (!a.mandateId) throw blocked();
  const saved = await tx.nativeOperationalInvoiceSubmission.findFirst({ where: {
    firmId: s.firmId, clientId: s.clientId, kind: s.kind, id: submissionId, actorId: { not: s.actorId },
    draft: { is: { periodId: a.periodId } } }, select: { actorId: true, invoiceId: true, draftId: true, journalId: true } });
  if (!saved) throw deny();
  const [row] = await tx.$queryRaw<{ value: unknown }[]>`SELECT public.native_operational_invoice_return_preview(
    ${s.firmId}::uuid,${s.clientId}::uuid,${submissionId}::uuid,${s.kind}::text,${s.actorId}::uuid,${a.epoch}::bigint) AS value`;
  const checked = proof.safeParse(row?.value);
  if (!checked.success || checked.data.invoiceId !== saved.invoiceId || checked.data.manifest.draftId !== saved.draftId ||
      checked.data['journalId'] !== saved.journalId || checked.data['submissionId'] !== submissionId ||
      checked.data['canPost'] !== false) throw blocked();
  return { ...checked.data, nativeReturnOnly: true, makerId: saved.actorId, clientId: s.clientId,
    periodId: a.periodId, canReturn: true };
}

export function previewNativeInvoice(actor: Actor, clientId: string, kind: InvoiceKind, invoiceId: string, body: unknown) {
  return read(actor, clientId, kind, 'SUBMIT', (tx,s,a) => makerPreview(tx,s,a,invoiceId,submissionInput(kind, body, false)));
}

export function previewNativeInvoiceReturn(actor: Actor, clientId: string, kind: InvoiceKind, submissionId: string, query: unknown) {
  return read(actor, clientId, kind, 'REVIEW', (tx,s,a) => {
    if (!z.strictObject({}).safeParse(query).success) throw invalid();
    return reviewerPreview(tx,s,a,submissionId);
  });
}

async function retained(tx: Tx, s: Scope, commandId: string, action: Action) {
  const where = { ...s, commandId };
  const key = { id: true, invoiceId: true, journalId: true } as const;
  const submitted = action === 'SUBMIT' ? await tx.nativeOperationalInvoiceSubmission.findFirst({
    where, select: { ...key, intentHash: true } }) : null;
  const returned = action === 'REVIEW' ? await tx.nativeOperationalInvoiceReturn.findFirst({
    where, select: { id: true, intentHash: true, submission: { select: key } } }) : null;
  const submission = submitted ?? returned?.submission;
  const intentHash = submitted?.intentHash ?? returned?.intentHash;
  if (!submission || !intentHash) return null;
  const receipt = { commandId, invoiceId: submission.invoiceId, submissionId: submission.id, kind: action,
    actorUserId: s.actorId, intentHash, outcome: returned ? 'RETURNED' : 'SUBMITTED', decisionId: returned?.id ?? null };
  return { receipt, journalId: submission.journalId };
}

export function nativeInvoiceReceipt(actor: Actor, clientId: string, kind: InvoiceKind, commandId: string, query: unknown) {
  const parsed = z.strictObject({ kind: z.enum(['SUBMIT','REVIEW']) }).safeParse(query);
  if (!parsed.success) throw invalid();
  const action = parsed.data.kind;
  return read(actor, clientId, kind, action, async (tx,s) => {
    const result = await retained(tx, s, commandId, action);
    if (!result) throw new UiError(404, 'command.receipt-not-found');
    if (kind === 'SALES') return result.receipt;
    return { ...result.receipt, draftId: null, draft: null, ...result, postingReceipt: null };
  });
}

async function digest(tx: Tx, statement: Prisma.Sql) {
  const [row] = await tx.$queryRaw<{ hash: string }[]>(statement);
  if (!row?.hash || !sha.safeParse(row.hash).success) throw blocked();
  return row.hash;
}

export function submitNativeInvoice(actor: Actor, clientId: string, kind: InvoiceKind, invoiceId: string, body: unknown) {
  return write(actor, clientId, kind, 'SUBMIT', async (tx,s,a) => {
    const input = submissionInput(kind, body, true);
    const intentHash = await digest(tx, Prisma.sql`SELECT public.native_operational_invoice_submit_intent(
      ${s.firmId}::uuid,${s.clientId}::uuid,${s.kind}::text,${s.actorId}::uuid,${a.epoch}::bigint,
      ${input.commandId}::uuid,${invoiceId}::uuid,${input.draftRevision}::bigint,${input.controlRoleId}::uuid,
      ${input.noTaxReason}::text,${input.sourceBasis}::text,${input.previewDigest}::text) AS hash`);
    const previous = await retained(tx,s,input.commandId,'SUBMIT');
    if (previous) {
      if (previous.receipt.intentHash !== intentHash) throw conflict();
      return previous.receipt;
    }
    const fresh = await makerPreview(tx,s,a,invoiceId,input);
    if (fresh.digest !== input.previewDigest) throw stale();
    const submission = await tx.nativeOperationalInvoiceSubmission.create({ data: {
      ...s, ...input, id: randomUUID(), actorEpoch: a.epoch, authorityEngagementId: a.seat,
      invoiceId, draftId: fresh.manifest.draftId, intentHash,
    }, select: { id: true } });
    const saved = await retained(tx,s,input.commandId,'SUBMIT');
    if (!saved || saved.receipt.intentHash !== intentHash || saved.receipt.submissionId !== submission.id) throw blocked();
    return saved.receipt;
  });
}

export function returnNativeInvoice(actor: Actor, clientId: string, kind: InvoiceKind, body: unknown) {
  return write(actor, clientId, kind, 'REVIEW', async (tx,s,a) => {
    const input = reviewInput(kind, body);
    const intentHash = await digest(tx, Prisma.sql`SELECT public.native_operational_invoice_return_intent(
      ${s.firmId}::uuid,${s.clientId}::uuid,${s.kind}::text,${s.actorId}::uuid,${a.epoch}::bigint,
      ${input.commandId}::uuid,${input.submissionId}::uuid,${input.reason}::text,${input.duplicateResolutionReason}::text,
      ${input.previewDigest}::text) AS hash`);
    const previous = await retained(tx,s,input.commandId,'REVIEW');
    if (previous) {
      if (previous.receipt.intentHash !== intentHash) throw conflict();
      return previous.receipt;
    }
    const fresh = await reviewerPreview(tx,s,a,input.submissionId);
    if (fresh.digest !== input.previewDigest) throw stale();
    const decision = await tx.nativeOperationalInvoiceReturn.create({ data: {
      ...s, ...input, id: randomUUID(), actorEpoch: a.epoch, authorityEngagementId: a.seat, intentHash,
    }, select: { id: true } });
    const saved = await retained(tx,s,input.commandId,'REVIEW');
    if (!saved || saved.receipt.intentHash !== intentHash || saved.receipt.decisionId !== decision.id) throw blocked();
    return saved.receipt;
  });
}
