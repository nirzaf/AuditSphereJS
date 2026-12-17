import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { creditPostingEnabled, lockNativeClient, nativeCreditAccess } from './native-bookkeeping.js';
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
const nonempty = z.string().trim().min(1).max(2000).refine(v => !v.includes('\0'));
const line = z.strictObject({ originalLineNumber: z.number().int().min(1).max(100),
  amount: z.string().regex(/^(0|[1-9]\d{0,12})\.\d{6}$/).refine(v => v !== '0.000000') });
const base = { creditNoteId: id, periodId: id, postingDate: z.iso.date().refine(v => !v.startsWith('0000')),
  reason: nonempty, sourceReceiptId: z.null(), sourceBasis: nonempty };
const sales = z.strictObject({ ...base, creditNoteReference: nonempty.pipe(z.string().max(100)),
  lines: z.array(line).min(1).max(99) });
const purchase = z.strictObject({ ...base, creditNoteReference: nonempty.pipe(z.string().max(200)),
  originalInvoiceId: id, supplierId: id, payableRoleId: id, unlinkedExceptionRationale: z.literal(''),
  lines: z.array(line.extend({ accountCode: nonempty.pipe(z.string().max(100)) })).min(1).max(99) });
const send = { commandId: id, previewDigest: sha, reviewed: z.literal(true) };
const decision = z.strictObject({ ...send, submissionId: id, decision: z.enum(['RETURN','APPROVE']), reason: nonempty });
const queryKind = z.strictObject({ kind: z.enum(['SUBMIT','REVIEW']) });

function decode<T>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid();
  return result.data;
}
function creditInput(kind: InvoiceKind, invoice: string | null, body: unknown, execute: boolean) {
  const parsed = kind === 'PURCHASE' ? execute
    ? decode(z.strictObject({ ...send, credit: purchase }), body)
    : { credit: decode(purchase, body), commandId: '', previewDigest: '' }
    : (() => {
      if (!invoice) throw invalid();
      const sale = execute ? decode(sales.extend(send), body)
        : decode(sales.extend({ previewDigest: z.literal(''), reviewed: z.literal(false) }), body);
      return { credit: sale, commandId: 'commandId' in sale ? sale.commandId : '', previewDigest: sale.previewDigest };
    })();
  const { credit, commandId, previewDigest } = parsed;
  const { creditNoteId, creditNoteReference, periodId, postingDate, reason, sourceBasis } = credit;
  const lines = [...credit.lines].sort((a,b) => a.originalLineNumber - b.originalLineNumber);
  if (new Set(lines.map(l => l.originalLineNumber)).size !== lines.length) throw invalid();
  const originalInvoiceId = 'originalInvoiceId' in credit ? credit.originalInvoiceId : invoice;
  if (!originalInvoiceId) throw invalid();
  const purchaseProof = 'supplierId' in credit ? { partyId: credit.supplierId, controlRoleId: credit.payableRoleId } : null;
  return { originalInvoiceId, commandId, previewDigest, purchaseProof,
    payload: { creditNoteId, creditNoteReference, periodId, postingDate, reason, sourceBasis, lines } };
}
type CreditInput = ReturnType<typeof creditInput>;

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

async function authority(tx: Tx, actor: Actor, clientId: string, action: Action | 'LIST') {
  await requireStaffSession(tx, actor);
  const access = await nativeCreditAccess(tx,actor,clientId);
  const seat = action === 'REVIEW' ? access.reviewer : action === 'SUBMIT' ? access.maker : access.maker ?? access.reviewer;
  if (!seat || !access.periodId || !access.mandateId) throw deny();
  return { ...access, seat, periodId: access.periodId, epoch: BigInt(actor.generation) };
}
type Authority = Awaited<ReturnType<typeof authority>>;
const scope = (actor: Actor, clientId: string, kind: InvoiceKind) =>
  ({ firmId: actor.firmId, clientId, actorId: actor.userId, kind });

async function read<T>(actor: Actor, clientId: string, kind: InvoiceKind, action: Action | 'LIST',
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


const storedPreview = z.looseObject({ digest: sha, partyId: id, controlRoleId: id,
  originalAmount: z.string(), previouslyCredited: z.string(), remainingCreditLimit: z.string(),
  duplicateWarnings: z.array(z.string()), manifest: z.looseObject({ creditNoteId:id,
    creditNoteReference: z.string(), periodId:id, totalCredit:z.string(), currency:z.string(), lines:z.array(z.unknown()) }) });
const storedReview = z.looseObject({ digest:sha, submissionId:id, journalId:id, journalRevision:z.literal('2'),
  canPost:z.boolean(), duplicateWarning:z.boolean(), postingBlock:z.string().nullable(), canReturn:z.literal(true), manifest:z.looseObject({ periodId:id, creditNoteId:id }) });

async function preview(tx: Tx, s: Scope, a: Authority, input: CreditInput) {
  const { originalInvoiceId, purchaseProof, payload: p } = input;
  if (p.periodId !== a.periodId) throw deny();
  const [row] = await tx.$queryRaw<{ view:unknown }[]>`
    SELECT public.native_credit_submit_preview(${s.firmId}::uuid,${s.clientId}::uuid,${s.kind}::text,
      ${originalInvoiceId}::uuid,${s.actorId}::uuid,${a.epoch}::bigint,${p.creditNoteId}::uuid,
      ${p.creditNoteReference}::text,${p.periodId}::uuid,${p.postingDate}::date,${p.reason}::text,
      ${p.sourceBasis}::text,${JSON.stringify(p.lines)}::jsonb) AS view`;
  const value = storedPreview.safeParse(row?.view);
  if (!value.success) throw blocked();
  const { manifest, digest, duplicateWarnings, originalAmount, previouslyCredited, remainingCreditLimit,
    partyId, controlRoleId } = value.data;
  if (manifest.periodId !== p.periodId || manifest.creditNoteId !== p.creditNoteId ||
      purchaseProof && (purchaseProof.partyId !== partyId || purchaseProof.controlRoleId !== controlRoleId)) throw blocked();
  return { nativeCreditReturnOnly: true, clientId:s.clientId, periodId:p.periodId,
    creditNoteId:p.creditNoteId, creditNoteReference:p.creditNoteReference, currency:manifest.currency,
    totalCredit:manifest.totalCredit, digest, originalAmount, previouslyCredited, remainingCreditLimit, manifest,
    ...(s.kind === 'SALES' ? { invoiceId:originalInvoiceId,lines:manifest.lines } : { originalInvoiceId,duplicateWarnings }) };
}

async function reviewPreview(tx: Tx, s: Scope, a: Authority, submissionId: string) {
  const retained = await tx.nativeOperationalCreditSubmission.findFirst({ where:{
    id:submissionId, firmId:s.firmId, clientId:s.clientId, kind:s.kind, periodId:a.periodId,
  }, select:{ actorId:true, creditNoteId:true, journalId:true } });
  if (!retained || retained.actorId === s.actorId) throw deny();
  const [row] = await tx.$queryRaw<{ view:unknown }[]>`
    SELECT public.native_credit_return_preview(${s.firmId}::uuid,${s.clientId}::uuid,${s.kind}::text,
      ${submissionId}::uuid,${s.actorId}::uuid,${a.epoch}::bigint) AS view`;
  const preview = storedReview.safeParse(row?.view);
  if (!preview.success || preview.data.submissionId !== submissionId || preview.data.manifest.periodId !== a.periodId ||
      preview.data.journalId !== retained.journalId || preview.data.manifest.creditNoteId !== retained.creditNoteId) throw blocked();
  const canPost = a.canPost && preview.data.canPost && preview.data.postingBlock === null;
  return { ...preview.data, canPost, nativeCreditReturnOnly:!canPost, nativeCreditPosting:canPost,
    postingBlock:canPost ? null : preview.data.postingBlock ?? 'Native credit posting is unavailable.',
    clientId:s.clientId, periodId:a.periodId, makerId:retained.actorId };
}

export function previewNativeCredit(actor: Actor, clientId: string, kind: InvoiceKind, invoiceId: string | null, body: unknown) {
  return read(actor,clientId,kind,'SUBMIT',(tx,s,a) => preview(tx,s,a,creditInput(kind,invoiceId,body,false)));
}

export function previewNativeCreditReturn(actor: Actor, clientId: string, kind: InvoiceKind, submissionId: string, query: unknown) {
  return read(actor,clientId,kind,'REVIEW',(tx,s,a) => {
    decode(z.strictObject({}),query);
    return reviewPreview(tx,s,a,submissionId);
  });
}

async function retained(tx: Tx, s: Scope, commandId: string) {
  const where = { ...s, commandId };
  const key = { id:true, originalInvoiceId:true, creditNoteId:true, partyId:true, controlRoleId:true } as const;
  const submission = await tx.nativeOperationalCreditSubmission.findFirst({ where, select:{ ...key, intentHash:true } });
  const returned = submission ? null : await tx.nativeOperationalCreditReturn.findFirst({
    where, select:{ id:true, intentHash:true, submission:{ select:key } } });
  const approved = submission || returned ? null : await tx.nativeOperationalCreditApproval.findFirst({ where,
    select:{ id:true, intentHash:true, journalRevision:true, submission:{ select:{ ...key, actorId:true,
      journalId:true, amount:true, currency:true, originalOpenItemId:true } }, openItem:true } });
  if (approved) {
    const posted = approved.submission, item = approved.openItem;
    if (!item || approved.journalRevision !== 3n || posted.actorId === s.actorId || item.approvalId !== approved.id ||
        item.submissionId !== posted.id || item.originalOpenItemId !== posted.originalOpenItemId ||
        item.journalId !== posted.journalId || item.currency !== posted.currency ||
        item.originalInvoiceId !== posted.originalInvoiceId || !item.originalAmount.eq(posted.amount)) throw blocked();
  }
  const row = submission ?? returned?.submission ?? approved?.submission;
  const intentHash = submission?.intentHash ?? returned?.intentHash ?? approved?.intentHash;
  if (!row || !intentHash) return null;
  const receipt = { commandId, creditNoteId:row.creditNoteId, submissionId:row.id, kind:submission ? 'SUBMIT' : 'REVIEW',
    actorUserId:s.actorId, intentHash, outcome:approved ? 'POSTED' : returned ? 'RETURNED' : 'SUBMITTED', decisionId:approved?.id ?? returned?.id ?? null,
    ...(s.kind === 'SALES' ? { invoiceId:row.originalInvoiceId } : {}) };
  return { receipt, partyId:row.partyId, controlRoleId:row.controlRoleId };
}

export function nativeCreditReceipt(actor: Actor, clientId: string, kind: InvoiceKind, commandId: string, query: unknown) {
  const action = decode(queryKind,query).kind;
  return read(actor,clientId,kind,action,async (tx,s,a) => {
    const result = await retained(tx,s,commandId);
    if (result?.receipt.outcome === 'POSTED' && !a.mayApprove) throw deny();
    if (!result || result.receipt.kind !== action) throw new UiError(404,'command.receipt-not-found');
    return result.receipt;
  });
}

async function intent(tx: Tx, s: Scope, a: Authority, commandId: string, target: string,
    operation: 'SUBMIT'|'RETURN'|'APPROVE', digest: string, payload: object) {
  const [row] = await tx.$queryRaw<{ hash:string }[]>`
    SELECT public.native_credit_intent(${s.firmId}::uuid,${s.clientId}::uuid,${s.kind}::text,${s.actorId}::uuid,
      ${a.epoch}::bigint,${commandId}::uuid,${target}::uuid,${operation}::text,
      ${digest}::text,${JSON.stringify(payload)}::jsonb) AS hash`;
  if (!row || !sha.safeParse(row.hash).success) throw blocked();
  return row.hash;
}

export function submitNativeCredit(actor: Actor, clientId: string, kind: InvoiceKind, invoiceId: string | null, body: unknown) {
  return write(actor,clientId,kind,'SUBMIT',async (tx,s,a) => {
    const input = creditInput(kind,invoiceId,body,true);
    const { commandId, previewDigest, originalInvoiceId, purchaseProof, payload } = input;
    const hash = await intent(tx,s,a,commandId,originalInvoiceId,'SUBMIT',previewDigest,payload);
    const previous = await retained(tx,s,commandId);
    if (previous) {
      if (previous.receipt.intentHash !== hash || purchaseProof && (previous.partyId !== purchaseProof.partyId ||
          previous.controlRoleId !== purchaseProof.controlRoleId)) throw conflict();
      return previous.receipt;
    }
    if ((await preview(tx,s,a,input)).digest !== previewDigest) throw stale();
    const { lines, postingDate, ...fields } = payload;
    const record = await tx.nativeOperationalCreditSubmission.create({ data:{
      ...s, ...fields, ...purchaseProof, commandId, previewDigest, id:randomUUID(), originalInvoiceId,
      postingDate:new Date(postingDate + 'T00:00:00Z'), requestedLines:lines, actorEpoch:a.epoch, authorityEngagementId:a.seat,
    }, select:{ id:true } });
    const saved = await retained(tx,s,commandId);
    if (saved?.receipt.intentHash !== hash || saved.receipt.submissionId !== record.id) throw blocked();
    return saved.receipt;
  });
}

export function decideNativeCredit(actor: Actor, clientId: string, kind: InvoiceKind, body: unknown) {
  return write(actor,clientId,kind,'REVIEW',async (tx,s,a) => {
    const input = kind === 'SALES' ? { ...decode(decision,body), duplicateResolutionReason:'' }
      : decode(decision.extend({ duplicateResolutionReason:reasonText }),body);
    const { commandId, previewDigest, submissionId, reason, duplicateResolutionReason } = input;
    const approval = input.decision === 'APPROVE';
    if (approval && !creditPostingEnabled()) throw invalid();
    if (approval && !a.canPost) throw deny();
    const hash = await intent(tx,s,a,commandId,submissionId,input.decision,previewDigest,{ reason, duplicateResolutionReason });
    const previous = await retained(tx,s,commandId);
    if (previous) {
      if (previous.receipt.intentHash !== hash) throw conflict();
      return previous.receipt;
    }
    const fresh = await reviewPreview(tx,s,a,submissionId);
    if (fresh.digest !== previewDigest) throw stale();
    if (approval && (!fresh.canPost || (fresh.duplicateWarning && !duplicateResolutionReason))) throw blocked();
    const data = { ...s, id:randomUUID(), commandId, previewDigest, submissionId, reason,
      duplicateResolutionReason, actorEpoch:a.epoch, authorityEngagementId:a.seat };
    const result = approval ? await tx.nativeOperationalCreditApproval.create({ data, select:{ id:true } })
      : await tx.nativeOperationalCreditReturn.create({ data, select:{ id:true } });
    const saved = await retained(tx,s,commandId);
    if (saved?.receipt.intentHash !== hash || saved.receipt.decisionId !== result.id) throw blocked();
    return saved.receipt;
  });
}

export function listNativeCredits(actor: Actor, clientId: string, kind: InvoiceKind, invoiceId: string | null, query: unknown) {
  return read(actor,clientId,kind,'LIST',async (tx,s,a) => {
    decode(z.strictObject({}),query);
    const scope = { firmId:s.firmId, clientId, kind, periodId:a.periodId };
    const actorScope = a.maker && a.reviewer ? {} : a.maker ? { actorId:s.actorId } : { actorId:{ not:s.actorId } };
    if (kind === 'SALES') {
      if (!invoiceId || !await tx.nativeOperationalInvoiceOpenItem.findFirst({
        where:{ ...scope, invoiceId, approval:{ is:{ submission:{ is:actorScope } } } }, select:{ id:true } })) throw deny();
    }
    const rows = await tx.nativeOperationalCreditSubmission.findMany({
      where:{ ...scope, ...actorScope, ...(invoiceId ? { originalInvoiceId:invoiceId } : {}) },
      select:{ id:true, creditNoteId:true, creditNoteReference:true, originalInvoiceId:true, amount:true,
        currency:true, postingDate:true, reason:true, actorId:true, journalId:true, journalSubmittedRevision:true,
        approved:{ include:{openItem:true} },
        originalOpenItemId:true, returned:{ select:{ actorId:true, reason:true, duplicateResolutionReason:true, journalRevision:true } } },
      orderBy:[{ createdAt:kind === 'SALES' ? 'asc' : 'desc' },{ id:'asc' }], take:101,
    });
    if (rows.length > 100) throw blocked();
    return rows.map(row => {
      if (row.journalSubmittedRevision !== 2n || row.returned &&
          (row.returned.journalRevision !== 3n || row.returned.actorId === row.actorId)) throw blocked();
      const posted = row.approved;
      const item = posted?.openItem;
      if (posted && (!item || row.returned || posted.actorId === row.actorId || posted.journalRevision !== 3n ||
          item.approvalId !== posted.id || item.creditNoteId !== row.creditNoteId ||
          item.originalOpenItemId !== row.originalOpenItemId || item.journalId !== row.journalId ||
          !item.originalAmount.eq(row.amount) || item.periodId !== a.periodId)) throw blocked();
      const outcome = posted ?? row.returned;
      return { nativeCreditReturnOnly:!posted, nativeCreditPosting:!!posted, clientId, periodId:a.periodId,
        creditNoteId:row.creditNoteId, creditNoteReference:row.creditNoteReference, submissionId:row.id,
        state:posted ? 'POSTED' : row.returned ? 'RETURNED' : 'SUBMITTED', currency:row.currency, amount:row.amount.toFixed(6),
        postingDate:row.postingDate.toISOString().slice(0,10), reason:row.reason, makerId:row.actorId,
        decision:posted ? 'APPROVE' : row.returned ? 'RETURN' : null, decisionReason:outcome?.reason ?? null, journalId:row.journalId,
        ...(kind === 'SALES' ? { unappliedCustomerCredit:!!item } : { originalInvoiceId:row.originalInvoiceId,
          duplicateResolutionReason:outcome?.duplicateResolutionReason ?? null, unappliedSupplierDebit:!!item }) };
    });
  });
}
