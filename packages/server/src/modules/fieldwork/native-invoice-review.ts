import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { invoicePostingEnabled, lockNativeClient, nativeInvoiceAccess, nativeInvoiceReviewAccess } from './native-bookkeeping.js';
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
  return { decision: v.decision, commandId: v.commandId, submissionId: v.submissionId, previewDigest: v.previewDigest,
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
  return { mayApprove: 'mayApprove' in access && access.mayApprove === true, seat: access.seat, periodId: access.period.id, mandateId: access.mandateId, epoch: BigInt(actor.generation) };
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
      typeof checked.data['canPost'] !== 'boolean' ||
      (s.kind === 'PURCHASE' && typeof checked.data['duplicateWarning'] !== 'boolean')) throw blocked();
  const enabled = a.mayApprove && invoicePostingEnabled();
  const canPost = enabled && checked.data['canPost'] === true && checked.data['postingBlock'] === null;
  return { ...checked.data, nativeReturnOnly: !enabled, nativeInvoicePosting: enabled, makerId: saved.actorId,
    clientId: s.clientId, periodId: a.periodId, canReturn: true, canPost,
    duplicateWarning: checked.data['duplicateWarning'] === true,
    postingBlock: canPost ? null : checked.data['postingBlock'] ?? 'gate.blocked' };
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

async function approvedPost(tx: Tx, firmId: string, clientId: string, actorId: string, commandId: string, kind?: InvoiceKind) {
  const approval = await tx.nativeOperationalInvoiceApproval.findFirst({
    where: { firmId, clientId, actorId, commandId, ...(kind ? {kind} : {}) },
    include: { submission: true, openItem: true } });
  if (!approval) return null;
  const s = approval.submission, item = approval.openItem;
  if (!item || item.invoiceId !== s.invoiceId || item.journalId !== s.journalId || item.approvalId !== approval.id ||
      item.submissionId !== s.id || item.controlRoleId !== s.controlRoleId || !item.originalAmount.gt(0) ||
      s.actorId === actorId || s.journalSubmittedRevision + 1n !== approval.journalRevision) throw blocked();
  const postingReceipt = { commandId, clientId, journalId: s.journalId, actorUserId: actorId,
    submittedRevision: s.journalSubmittedRevision.toString(), postedRevision: approval.journalRevision.toString(),
    previewDigest: approval.previewDigest, intentHash: approval.intentHash, recordedAt: approval.createdAt.toISOString(),
    status: 'POSTED', invoiceOrigin: s.kind === 'SALES' ? {
      clientId, journalId: s.journalId, invoiceId: s.invoiceId, submissionId: s.id,
      draftRevision: s.draftRevision.toString(), journalSubmittedRevision: s.journalSubmittedRevision.toString(),
    } : null };
  return { receipt: { commandId, invoiceId: s.invoiceId, submissionId: s.id, kind: 'REVIEW', actorUserId: actorId,
    intentHash: approval.intentHash, outcome: 'POSTED', decisionId: approval.id }, journalId: s.journalId, postingReceipt };
}

// An invoice posting receipt is not a generic journal permission. Only the
// actor holding the independent invoice approval authority may recover it.
export async function nativeInvoicePostingReceipt(actor: Actor, clientId: string, commandId: string) {
  const view = await db.$transaction(async tx => {
    await requireStaffSession(tx, actor);
    const access = await nativeInvoiceReviewAccess(tx, actor, clientId);
    if (!access?.mayApprove) return null;
    const result = await approvedPost(tx, actor.firmId, clientId, actor.userId, commandId);
    return result ? { access, receipt: result.postingReceipt } : null;
  }, { isolationLevel: 'RepeatableRead' });
  if (!view) return null;
  await requireStaffSession(db, actor);
  if (!isDeepStrictEqual(view.access, await nativeInvoiceReviewAccess(db, actor, clientId))) throw deny();
  return view.receipt;
}

async function retained(tx: Tx, s: Scope, commandId: string, action: Action) {
  if (action === 'REVIEW') {
    const posted = await approvedPost(tx,s.firmId,s.clientId,s.actorId,commandId,s.kind);
    if (posted) return posted;
  }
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
  return { receipt, journalId: submission.journalId, postingReceipt: null };
}

export function nativeInvoiceReceipt(actor: Actor, clientId: string, kind: InvoiceKind, commandId: string, query: unknown) {
  const parsed = z.strictObject({ kind: z.enum(['SUBMIT','REVIEW']) }).safeParse(query);
  if (!parsed.success) throw invalid();
  const action = parsed.data.kind;
  return read(actor, clientId, kind, action, async (tx,s,a) => {
    const result = await retained(tx, s, commandId, action);
    if (result?.postingReceipt && !a.mayApprove) throw deny();
    if (!result) throw new UiError(404, 'command.receipt-not-found');
    if (kind === 'SALES') return result.receipt;
    return { ...result.receipt, draftId: null, draft: null, ...result };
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

export function decideNativeInvoice(actor: Actor, clientId: string, kind: InvoiceKind, body: unknown) {
  return write(actor, clientId, kind, 'REVIEW', async (tx,s,a) => {
    const { decision, ...input } = reviewInput(kind, body);
    const approving = decision === 'APPROVE';
    if (approving && !a.mayApprove) throw blocked();
    const fn = approving ? Prisma.sql`public.native_operational_invoice_approve_intent` :
      Prisma.sql`public.native_operational_invoice_return_intent`;
    const intentHash = await digest(tx, Prisma.sql`SELECT ${fn}(
      ${s.firmId}::uuid,${s.clientId}::uuid,${s.kind}::text,${s.actorId}::uuid,${a.epoch}::bigint,
      ${input.commandId}::uuid,${input.submissionId}::uuid,${input.reason}::text,${input.duplicateResolutionReason}::text,
      ${input.previewDigest}::text) AS hash`);
    const previous = await retained(tx,s,input.commandId,'REVIEW');
    if (previous) {
      if (previous.receipt.intentHash !== intentHash) throw conflict();
      return previous.receipt;
    }
    if (approving && !invoicePostingEnabled()) throw blocked();
    const fresh = await reviewerPreview(tx,s,a,input.submissionId);
    if (fresh.digest !== input.previewDigest) throw stale();
    const data = { ...s, ...input, id: randomUUID(), actorEpoch: a.epoch, authorityEngagementId: a.seat, intentHash };
    if (approving) {
      if (!fresh.canPost || fresh.postingBlock !== null) throw blocked();
      if (kind === 'PURCHASE' && fresh.duplicateWarning && !input.duplicateResolutionReason) {
        throw new UiError(400, 'mapping.invalid');
      }
      const occupied = await tx.nativeOperationalJournalTransition.findFirst({ where: {
        firmId: s.firmId, clientId, commandId: input.commandId, action: 'POST',
      }, select: { id: true } });
      if (occupied || await tx.nativeOperationalInvoiceApproval.findFirst({ where: {
        firmId: s.firmId, clientId, commandId: input.commandId,
      }, select: { id: true } })) throw conflict();
      await tx.nativeOperationalInvoiceApproval.create({ data, select: { id: true } });
    } else {
      await tx.nativeOperationalInvoiceReturn.create({ data, select: { id: true } });
    }
    const saved = await retained(tx,s,input.commandId,'REVIEW');
    if (!saved || saved.receipt.intentHash !== intentHash || saved.receipt.decisionId !== data.id ||
        (approving && (!saved.postingReceipt || saved.receipt.outcome !== 'POSTED'))) throw blocked();
    return saved.receipt;
  });
}
