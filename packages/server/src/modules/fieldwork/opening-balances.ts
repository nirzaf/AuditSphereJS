import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NativeOpeningBalanceVerification as Verification, NativeOpeningBalanceRevision as Revision } from '../../generated/prisma/client.js';
import { dotnetJsonHash } from '../../platform/dotnet-json.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, completionRead, completionWrite, conflict, denied, stale,
  type CompletionActor, type CompletionAuthority, type CompletionTx } from './completion-authority.js';
import { calculateOpeningBalance, decodeOpeningBalanceCommand, decodeOpeningBalanceDate,
  openingBalanceCommandHash, OpeningBalanceInputError, type OpeningBalanceCommand } from './native-opening-balance-input.js';

type Context = CompletionAuthority;
const id = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i).toLowerCase()
  .refine(value => value !== '00000000-0000-0000-0000-000000000000');
const receiptQuery = z.strictObject({ requestHash: z.string().regex(/^[0-9a-f]{64}$/) });
const stateQuery = z.strictObject({ asOfDate: z.string() });
const atDate = (day: string) => new Date(day + 'T00:00:00Z');
const dateString = (date: Date) => date.toISOString().slice(0, 10);
const includeHead = { revisions: { orderBy: { revision: 'desc' }, take: 1 } } as const;
const includeRevision = { revision: { include: { verification: true } } } as const;
const invalid = () => new UiError(400, 'request.invalid', 'Check the exact opening comparison, author, references and review.');
const staleRecord = () => new UiError(409, 'revision.stale', 'Refresh the exact opening-balance preparation before submitting.');
const messages = {
  PREPARE: 'Record this comparison; this does not independently approve it.',
  REVIEW: 'Independently review this exact current opening-balance preparation.',
};

function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalid();
  return parsed.data;
}

function parse<T>(decode: () => T): T {
  try { return decode(); }
  catch (e) {
    if (e instanceof OpeningBalanceInputError) throw e.code === 'scope.denied' ? denied() : invalid();
    throw e;
  }
}

function snapshot(record: Verification, row: Revision | undefined) {
  if (!row || row.verificationId !== record.id) throw blocked('The retained opening comparison is incomplete.');
  const openingSignedTotal = row.openingSignedTotal.toFixed(), agreedSignedTotal = row.agreedSignedTotal.toFixed();
  const calculation = calculateOpeningBalance(openingSignedTotal, agreedSignedTotal, row.accountingPoliciesConsistent);
  if (calculation.differenceAmount !== row.differenceAmount.toFixed() || calculation.conclusion !== row.conclusion)
    throw blocked('The retained opening comparison is inconsistent.');
  const currentIndependentReview = calculation.comparisonResolved && row.action === 'REVIEW' && !!row.reviewedAt &&
    !!row.reviewedByUserId && row.reviewedByUserId !== record.recordedByUserId && row.reviewedBasisRevision === row.revision - 1n;
  return {
    id: record.id, engagementId: record.engagementId, procedureId: null, priorPeriodId: null,
    priorReference: row.priorReference, asOfDate: dateString(record.asOfDate), currency: row.currency,
    openingSignedTotal, agreedSignedTotal, ...calculation, accountingPoliciesConsistent: row.accountingPoliciesConsistent,
    rationale: row.rationale, evidenceReferences: row.evidenceReferences, revision: String(row.revision),
    recordedByUserId: record.recordedByUserId, recordedAt: row.recordedAt.toISOString(),
    reviewedByUserId: row.reviewedByUserId, reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reviewedBasisRevision: row.reviewedBasisRevision?.toString() ?? null, reviewComment: row.reviewComment, currentIndependentReview,
  };
}

async function byId(tx: CompletionTx, ctx: Context, verificationId: string) {
  const row = await tx.nativeOpeningBalanceVerification.findFirst({
    where: { ...ctx.scope, id: verificationId }, include: includeHead,
  });
  if (!row) throw denied();
  return snapshot(row, row.revisions[0]);
}

async function state(tx: CompletionTx, ctx: Context, actor: CompletionActor, asOfDate: string) {
  const { scope, prepare, review, obstacle } = ctx;
  if (asOfDate < ctx.periodStart || asOfDate > ctx.periodEnd) throw invalid();
  const row = await tx.nativeOpeningBalanceVerification.findFirst({
    where: { ...scope, asOfDate: atDate(asOfDate) }, include: includeHead,
  });
  const record = row && snapshot(row, row.revisions[0]);
  const own = record?.recordedByUserId === actor.userId;
  const canPrepare = prepare && !obstacle && (!record || own);
  const canReview = review && !obstacle && !!record && !own && record.comparisonResolved &&
    !record.currentIndependentReview && record.currency === ctx.currency;
  const blockers: string[] = [];
  if (obstacle) blockers.push(obstacle);
  if (record && !record.comparisonResolved) blockers.push('Resolve the opening-balance difference before independent review.');
  if (record && record.currency !== ctx.currency) blockers.push('Refresh the preparation in the current engagement currency.');
  return {
    nativeManualOpeningBalances: true, engagementId: scope.engagementId, clientId: scope.clientId, asOfDate,
    expectedRevision: record?.revision ?? '0',
    reviewBasis: dotnetJsonHash(['native-opening-balance.basis.v1', ctx.basis, asOfDate, record]),
    record, canPrepare, canReview, blockers,
  };
}

export function openingState(actor: CompletionActor, engagement: string, raw: unknown) {
  const asOfDate = parse(() => decodeOpeningBalanceDate(checked(stateQuery, raw).asOfDate));
  return completionRead(actor, checked(id, engagement), (tx, ctx) => state(tx, ctx, actor, asOfDate));
}

export function openingDetail(actor: CompletionActor, engagement: string, key: string, raw: unknown) {
  checked(z.strictObject({}), raw);
  const verificationId = checked(id, key);
  return completionRead(actor, checked(id, engagement), (tx, ctx) => byId(tx, ctx, verificationId));
}

async function preview(tx: CompletionTx, ctx: Context, actor: CompletionActor, body: OpeningBalanceCommand) {
  const { fields, requestId, reviewBasis, expectedRevision, expectedVerificationId } = body;
  if (fields && fields.currency !== ctx.currency) throw invalid();
  const asOfDate = fields?.asOfDate ?? (await byId(tx, ctx, checked(id, expectedVerificationId))).asOfDate;
  const current = await state(tx, ctx, actor, asOfDate);
  if (current.reviewBasis !== reviewBasis || current.expectedRevision !== expectedRevision ||
      (current.record?.id ?? null) !== expectedVerificationId) throw staleRecord();
  const action = fields ? 'PREPARE' as const : 'REVIEW' as const;
  const canProceed = fields ? current.canPrepare : current.canReview;
  const blockers = canProceed ? [] : current.blockers.length ? current.blockers :
    [fields ? 'Current preparation authority is required; only the recording auditor can revise this record.' :
      'A different authorized reviewer and eligible unreviewed preparation are required.'];
  const requestHash = openingBalanceCommandHash({ firmId: actor.firmId, userId: actor.userId,
    sessionEpoch: BigInt(actor.generation) }, ctx.scope.engagementId, action, body);
  return { requestId, action, requestHash, reviewBasis, expectedRevision, canProceed, blockers,
    currentRecord: current.record, summary: messages[action] };
}
type Preview = Awaited<ReturnType<typeof preview>>;

async function receipt(tx: CompletionTx, ctx: Context, actor: CompletionActor, requestId: string, hash: string,
  command?: { action: Preview['action']; inputJson: string; expectedRevision: string; reviewBasis: string }) {
  const row = await tx.nativeOpeningBalanceReceipt.findUnique({ where: { firmId_actorId_requestId: {
    firmId: actor.firmId, actorId: actor.userId, requestId,
  } }, include: includeRevision });
  if (!row) return null;
  if (String(row.actorEpoch) !== actor.generation) throw stale();
  if (row.engagementId !== ctx.scope.engagementId || row.clientId !== ctx.scope.clientId || row.requestHash !== hash ||
      command && (row.action !== command.action || row.inputJson !== command.inputJson ||
        String(row.expectedRevision) !== command.expectedRevision || row.reviewBasis !== command.reviewBasis)) throw conflict();
  // Return only the exact retained revision, never the latest projection or arbitrary historical JSON.
  const previous = row.expectedRevision === 0n ? null : await tx.nativeOpeningBalanceRevision.findFirst({
    where: { ...ctx.scope, verificationId: row.verificationId, revision: row.expectedRevision },
  });
  if (!previous && row.expectedRevision !== 0n) throw blocked('The prior opening-balance revision is unavailable.');
  const action = row.action === 'REVIEW' ? 'REVIEW' : 'PREPARE';
  const retained = { requestId, action, requestHash: row.requestHash, reviewBasis: row.reviewBasis,
    expectedRevision: String(row.expectedRevision), canProceed: true, blockers: [],
    currentRecord: previous && snapshot(row.revision.verification, previous), summary: messages[action] };
  if (row.previewJson !== JSON.stringify(retained)) throw blocked('The retained preview does not match its revision.');
  return { id: row.id, engagementId: row.engagementId, verificationId: row.verificationId,
    actorId: row.actorId, actorEpoch: String(row.actorEpoch), requestId, requestHash: row.requestHash,
    action, createdAt: row.createdAt.toISOString(), preview: retained, result: snapshot(row.revision.verification, row.revision) };
}

export function openingReceipt(actor: CompletionActor, engagement: string, key: string, raw: unknown) {
  const { requestHash } = checked(receiptQuery, raw), requestId = checked(id, key);
  return completionRead(actor, checked(id, engagement), async (tx, ctx) => {
    const saved = await receipt(tx, ctx, actor, requestId, requestHash);
    return { found: !!saved, receipt: saved };
  });
}

export function commandOpeningBalance(actor: CompletionActor, engagement: string, reviewId: string | null, raw: unknown, execute: boolean) {
  const engagementId = checked(id, engagement);
  const body = parse(() => decodeOpeningBalanceCommand(raw, reviewId === null ? 'PREPARE' : 'REVIEW'));
  if (reviewId !== null && checked(id, reviewId) !== body.expectedVerificationId) throw denied();
  if (execute ? !body.reviewed || !body.expectedRequestHash : body.reviewed || body.expectedRequestHash !== null) throw invalid();
  if (body.fields) {
    const { openingSignedTotal, agreedSignedTotal, accountingPoliciesConsistent } = body.fields;
    parse(() => calculateOpeningBalance(openingSignedTotal, agreedSignedTotal, accountingPoliciesConsistent));
  }
  if (!execute) return completionRead(actor, engagementId, (tx, ctx) => preview(tx, ctx, actor, body));
  return completionWrite(actor, engagementId, async (tx, ctx) => {
    const { scope } = ctx;
    const { requestId, fields, expectedVerificationId, expectedRevision, reviewBasis, expectedRequestHash } = body;
    if (!expectedRequestHash) throw invalid();
    if (ctx.obstacle) throw blocked(ctx.obstacle);
    if (fields ? !ctx.prepare : !ctx.review) throw blocked();
    const inputJson = JSON.stringify({ expectedRevision, reviewBasis, expectedVerificationId, fields, comment: body.comment });
    const retained = await receipt(tx, ctx, actor, requestId, expectedRequestHash, {
      inputJson, expectedRevision, reviewBasis, action: fields ? 'PREPARE' : 'REVIEW',
    });
    if (retained) return retained;

    const reviewed = await preview(tx, ctx, actor, body);
    if (reviewed.requestHash !== expectedRequestHash) throw conflict();
    if (!reviewed.canProceed) throw blocked(reviewed.blockers[0]);
    const record = reviewed.currentRecord;
    const verificationId = expectedVerificationId ?? randomUUID(), now = new Date();
    const revision = BigInt(expectedRevision) + 1n;
    if (fields && !record) {
      await tx.nativeOpeningBalanceVerification.create({ data: { ...scope, id: verificationId, createdAt: now,
        asOfDate: atDate(fields.asOfDate), recordedByUserId: actor.userId } });
    }
    const input = fields ?? record;
    if (!input) throw invalid();
    await tx.nativeOpeningBalanceRevision.create({ data: { ...scope, verificationId, revision, action: reviewed.action,
      priorReference: input.priorReference, currency: input.currency, openingSignedTotal: input.openingSignedTotal,
      agreedSignedTotal: input.agreedSignedTotal, accountingPoliciesConsistent: input.accountingPoliciesConsistent,
      rationale: input.rationale, evidenceReferences: input.evidenceReferences,
      recordedAt: record && !fields ? new Date(record.recordedAt) : now,
      reviewedByUserId: fields ? null : actor.userId, reviewedAt: fields ? null : now,
      // Repreparation preserves the previous review's historical basis and comment, never its approval.
      reviewedBasisRevision: fields ? (record?.reviewedBasisRevision ? BigInt(record.reviewedBasisRevision) : null) : BigInt(expectedRevision),
      reviewComment: fields ? record?.reviewComment ?? null : body.comment,
    } });
    await tx.nativeOpeningBalanceReceipt.create({ data: { ...scope, id: randomUUID(), verificationId, actorId: actor.userId,
      actorEpoch: BigInt(actor.generation), requestId, requestHash: expectedRequestHash, reviewBasis, action: reviewed.action,
      expectedRevision: BigInt(expectedRevision), resultRevision: revision, inputJson, previewJson: JSON.stringify(reviewed),
    } });
    const saved = await receipt(tx, ctx, actor, requestId, expectedRequestHash);
    if (!saved) throw blocked('The exact written comparison is unavailable.');
    return saved;
  });
}
