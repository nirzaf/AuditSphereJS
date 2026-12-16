import { randomUUID } from 'node:crypto';
import { assertManualAccounts } from './native-account-controls.js';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma, NativeOperationalJournalDraft } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { readNativeOperationalLedger } from './native-operational-ledger.js';
import { nativePeriodAccess, lockNativeClient } from './native-bookkeeping.js';
import { nativeInvoicePostingReceipt } from './native-invoice-review.js';
import { clientNativeStoredAmount, calculateClientOperationalJournal } from './client-operational-journal-calculator.js';

type Tx = Prisma.TransactionClient;
const deny = () => new UiError(403, 'scope.denied');
const invalid = () => new UiError(400, 'mapping.invalid');
const blocked = () => new UiError(400, 'gate.blocked');
const duplicate = () => new UiError(400, 'idempotency.conflict');
const stale = () => new UiError(400, 'revision.stale');
const trim = (limit: number, required = true) => z.string().trim().min(required ? 1 : 0).max(limit)
  .refine(text => !text.includes('\0'));
const idText = z.uuid().toLowerCase();
const pageNumber = z.string().regex(/^\d{1,5}$/).transform(Number);
const selection = z.strictObject({
  periodId: idText.optional(), status: z.enum(['DRAFT','RETURNED','SUBMITTED','POSTED']).optional(),
  page: pageNumber.refine(n => n <= 10000).default(0), pageSize: pageNumber.refine(n => n >= 1 && n <= 100).default(25),
});
const amount = z.string().max(48).transform(raw => clientNativeStoredAmount(raw)?.toFixed() ?? '').refine(Boolean);
const contentFields = {
  description: trim(1000),
  postingDate: z.iso.date().refine(value => value > '0001-01-01').transform(value => new Date(value + 'T00:00:00.000Z')),
  lines: z.array(z.strictObject({ accountCode: trim(100), description: trim(1000, false), debit: amount, credit: amount })).min(2).max(100),
};
const draft = z.strictObject({ ...contentFields, reviewed: z.literal(true), periodId: idText,
  acceptanceDecisionId: idText, journalNumber: trim(100) });

async function access(tx: Tx, actor: Actor, clientId: string, mode: 'period' | 'draft' | 'review' | 'read') {
  await requireStaffSession(tx, actor);
  const authority = await nativePeriodAccess(tx, actor, clientId);
  if (!authority) throw deny();
  if (mode === 'period' ? !authority.manager : mode === 'draft' ? !authority.writer :
      mode === 'review' ? !authority.reviewer : !authority.writer && !authority.reviewer) throw deny();
  return authority;
}

export async function createNativePeriod(actor: Actor, clientId: string, nativeProfileId: string, mandateId: string,
  values: { periodCode: string; startDate: Date; endDate: Date; basis: string; currency: string }) {
  const initial = await access(db, actor, clientId, 'period');
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const current = await access(tx, actor, clientId, 'period');
    if (!current.manager) throw deny();
    if (!current.mandateId) throw blocked();
    if (current.profile.profileId !== nativeProfileId || mandateId !== current.mandateId) throw stale();
    if (current.period) throw duplicate();
    if (!isDeepStrictEqual(current, initial)) throw stale();
    if (values.currency !== current.profile.currency) throw invalid();
    const id = randomUUID();
    await tx.nativeBookkeepingPeriod.create({ data: {
      ...values, id, firmId: actor.firmId, clientId, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
      authorityEngagementId: current.manager, mandateId, nativeProfileId, profileRevision: 1n,
    } });
    const after = await access(tx, actor, clientId, 'period');
    if (after.period?.id !== id || after.manager !== current.manager || after.mandateId !== mandateId) throw deny();
    return { id };
  }, { isolationLevel: 'ReadCommitted' });
}

async function chartForDraft(tx: Tx, scope: { firmId: string; clientId: string }, postingDate: Date,
  lines: z.infer<typeof draft>['lines']) {
  // Never guess that a later published chart silently supersedes another covering this date.
  const charts = await tx.clientLedgerChart.findMany({ where: { ...scope, status: 'APPROVED', effectiveFrom: { lte: postingDate },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: postingDate } }] }, take: 2,
    select: { id: true, publicationDigest: true, publishedAt: true, createdByUserId: true, publishedByUserId: true } });
  const chart = charts[0];
  if (charts.length !== 1 || !chart?.publicationDigest || !chart.publishedAt || chart.publishedAt > new Date() ||
      !chart.publishedByUserId || chart.publishedByUserId === chart.createdByUserId) throw blocked();
  const codes = [...new Set(lines.map(row => row.accountCode))];
  const accounts = await tx.clientLedgerAccount.findMany({ where: { ...scope, chartId: chart.id,
    status: 'ACTIVE', isPosting: true, accountCode: { in: codes } }, take: 101,
    select: { id: true, accountCode: true, accountName: true } });
  const byCode = new Map(accounts.map(account => [account.accountCode, account]));
  if (accounts.length !== codes.length || byCode.size !== codes.length || codes.some(code => !byCode.has(code))) throw invalid();
  await assertManualAccounts(tx, scope, chart.id, accounts, postingDate);
  return { chartVersionId: chart.id, chartPublicationDigest: chart.publicationDigest, byCode };
}

export async function createNativeJournal(actor: Actor, clientId: string, input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true)
    throw new UiError(400, 'request.invalid');
  const parsed = draft.safeParse(input);
  if (!parsed.success || !calculateClientOperationalJournal(parsed.data.lines).valid) throw invalid();
  const { periodId, journalNumber, description, postingDate, lines, acceptanceDecisionId } = parsed.data;
  const scope = { firmId: actor.firmId, clientId };
  const initial = await access(db, actor, clientId, 'draft');
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const current = await access(tx, actor, clientId, 'draft');
    const { writer, mandateId, period, profile } = current;
    if (!writer || period?.id !== periodId) throw deny();
    if (!mandateId || postingDate < period.startDate || postingDate > period.endDate) throw blocked();
    if (mandateId !== acceptanceDecisionId || !isDeepStrictEqual(initial, current)) throw stale();
    if (await tx.nativeOperationalJournalDraft.count({ where: { ...scope, periodId, journalNumber } })) throw duplicate();
    const { chartVersionId, chartPublicationDigest, byCode } = await chartForDraft(tx, scope, postingDate, lines);
    const id = randomUUID();
    await tx.nativeOperationalJournalDraft.create({ data: { ...scope, id, periodId, journalNumber, description, postingDate,
      nativeProfileId: profile.profileId, profileRevision: 1n, mandateId, actorId: actor.userId, actorEpoch: BigInt(actor.generation),
      authorityEngagementId: writer, chartVersionId, chartPublicationDigest, currency: period.currency, lineCount: lines.length } });
    await tx.nativeOperationalJournalDraftLine.createMany({ data: lines.map((line, index) => {
      const account = byCode.get(line.accountCode)!;
      return { ...scope, id: randomUUID(), journalId: id, chartVersionId, lineNumber: index + 1,
        ...line, accountId: account.id, accountName: account.accountName };
    }) });
    if (!isDeepStrictEqual(current, await access(tx, actor, clientId, 'draft'))) throw deny();
    return { id };
  }, { isolationLevel: 'ReadCommitted' });
}

const resolvedLine = z.strictObject({
  lineNumber: z.number().int().positive(), accountId: idText, accountCode: trim(100),
  accountName: z.string().min(1).max(200), description: trim(1000, false), debit: amount, credit: amount,
});
const renderedContent = z.strictObject({ description: trim(1000), postingDate: z.iso.date(),
  lines: z.array(resolvedLine).min(2).max(100) });

function summary(row: NativeOperationalJournalDraft, status: string, revision: bigint) {
  return { id: row.id, periodId: row.periodId, journalNumber: row.journalNumber, description: row.description,
    postingDate: uiDate(row.postingDate), currency: row.currency, status, revision: revision.toString(),
    createdByUserId: row.actorId, invoiceOrigin: null };
}

// Content and workflow events share a single revision namespace. Never read draft
// origin facts as if they were the current lines after an edit or a return.
async function readJournal(tx: Tx, actor: Actor, clientId: string, id: string) {
  const row = await tx.nativeOperationalJournalDraft.findFirst({ where: { id, firmId: actor.firmId, clientId },
    include: { lines: { orderBy: { lineNumber: 'asc' } } } });
  if (!row) throw deny();
  const links = await tx.nativeOperationalJournalTransition.findMany({
    where: { firmId: actor.firmId, clientId, journalId: id }, orderBy: { resultRevision: 'asc' }, take: 10001,
    select: { action: true, sourceRevision: true, resultRevision: true, status: true, sourceStatus: true,
      reason: true, actorId: true, createdAt: true },
  });
  if (links.length > 10000) throw blocked();
  let status = row.status, revision = row.revision;
  for (const link of links) {
    if (link.sourceRevision !== revision || link.sourceStatus !== status || link.resultRevision !== revision + 1n) throw blocked();
    status = link.status;
    revision = link.resultRevision;
  }
  const latest = await tx.nativeOperationalJournalTransition.findFirst({ where: { firmId: actor.firmId, clientId,
    journalId: id, action: { in: ['EDIT','REWORK'] } }, orderBy: { resultRevision: 'desc' }, select: { content: true } });
  const content = renderedContent.safeParse(latest ? latest.content : {
    postingDate: uiDate(row.postingDate), description: row.description,
    lines: row.lines.map(line => ({ lineNumber: line.lineNumber, accountId: line.accountId,
      accountCode: line.accountCode, accountName: line.accountName, description: line.description,
      debit: line.debit.toFixed(6), credit: line.credit.toFixed(6) })),
  });
  if (!content.success || row.lineCount !== row.lines.length || content.data.lines.some((line, i) => line.lineNumber !== i + 1)
      || !calculateClientOperationalJournal(content.data.lines).valid) throw blocked();
  const post = links.find(link => link.action === 'POST');
  const decisions = links.filter(link => link.action === 'RETURN' || link.action === 'POST').map(link => ({
    revision: link.sourceRevision.toString(), decision: link.action === 'POST' ? 'APPROVE' : 'RETURN', reason: link.reason,
    actorUserId: link.actorId, createdAt: link.createdAt.toISOString(),
  }));
  return { row, status, revision, content: content.data, decisions, post };
}

type Authority = Awaited<ReturnType<typeof access>>;
async function withJournalRead<T>(actor: Actor, clientId: string, read: (tx: Tx, authority: Authority) => Promise<T>) {
  const snapshot = await db.$transaction(async tx => {
    const authority = await access(tx, actor, clientId, 'read');
    return { authority, result: await read(tx, authority) };
  }, { isolationLevel: 'RepeatableRead' });
  if (!isDeepStrictEqual(snapshot.authority, await access(db, actor, clientId, 'read'))) throw deny();
  return snapshot.result;
}

export async function readNativeJournals(actor: Actor, clientId: string, journalId: string | null, input: unknown) {
  const parsed = selection.safeParse(input);
  if (!parsed.success) throw invalid();
  const { page, pageSize, periodId, status } = parsed.data;
  return withJournalRead(actor, clientId, async (tx, authority) => {
    if (periodId && authority.period?.id !== periodId) throw deny();
    const active = !!authority.mandateId && !!authority.period;
    const support = { nativeDraftOnly: false, nativeJournalReview: true, nativePosting: true, canReadLedger: active && !authority.openingPending, canDraft: active && !!authority.writer,
      canReview: active && !!authority.reviewer };
    if (journalId) {
      const journal = await readJournal(tx, actor, clientId, journalId);
      const { row, revision, content, decisions } = journal;
      if (row.periodId !== authority.period?.id) throw deny();
      const mine = row.actorId === actor.userId;
      const reversal = await journalReversal(tx, actor, clientId, journal);
      const canEdit = support.canDraft && mine && !reversal.reversalOf && journal.status === 'DRAFT';
      const canRework = support.canDraft && mine && !reversal.reversalOf && journal.status === 'RETURNED';
      const canReverse = postingEnabled() && active && !!authority.reverser && journal.status === 'POSTED' &&
        !reversal.reversalOf && !reversal.reversedBy;
      return { ...support, ...summary(row, journal.status, revision), ...content, clientId, createdAt: row.createdAt.toISOString(),
        postedAt: journal.post?.createdAt.toISOString() ?? null, postedByUserId: journal.post?.actorId ?? null,
        canPost: postingEnabled() && active && !authority.openingPending && !!authority.poster && !mine && journal.status === 'SUBMITTED', decisions, ...reversal, canEdit, canRework, canReverse,
        canSubmit: support.canDraft && mine && (journal.status === 'DRAFT' || journal.status === 'RETURNED'), canReturn: support.canReview && !mine && journal.status === 'SUBMITTED' };
    }
    // Filter by current heads before counting or paging, not by historical origins.
    const target = periodId ?? null, selected = status ?? null;
    type Page = { size: number; journals: Prisma.JsonValue };
    const pages = await tx.$queryRaw<Page[]>`WITH scoped AS MATERIALIZED (
      SELECT d.id, d."periodId", d."journalNumber", d.currency, d."createdAt", d."actorId" AS "createdByUserId",
        coalesce(h.status,d.status) AS status, coalesce(h."resultRevision",d.revision)::text AS revision
      FROM "NativeOperationalJournalDraft" d
      LEFT JOIN LATERAL (
        SELECT t.status, t."resultRevision" FROM "NativeOperationalJournalTransition" t
        WHERE t."firmId"=d."firmId" AND t."clientId"=d."clientId" AND t."journalId"=d.id
        ORDER BY t."resultRevision" DESC LIMIT 1
      ) h ON TRUE
      WHERE d."firmId"=${actor.firmId}::uuid AND d."clientId"=${clientId}::uuid
        AND (${target}::uuid IS NULL OR d."periodId"=${target}::uuid)
        AND (${selected}::text IS NULL OR coalesce(h.status,d.status)=${selected}::text)
    ), windowed AS (
      SELECT * FROM scoped ORDER BY "createdAt" DESC, id DESC LIMIT ${pageSize} OFFSET ${page * pageSize}
    )
    SELECT (SELECT count(*)::int FROM scoped) AS size, coalesce(jsonb_agg(
      (to_jsonb(w)-'createdAt') || jsonb_build_object('invoiceOrigin', NULL,
        'description',coalesce(c.content->>'description',d.description),
        'postingDate',coalesce(c.content->>'postingDate',to_char(d."postingDate",'YYYY-MM-DD')))
      ORDER BY w."createdAt" DESC,w.id DESC), '[]'::jsonb) AS journals
    FROM windowed w JOIN "NativeOperationalJournalDraft" d ON d.id=w.id AND d."firmId"=${actor.firmId}::uuid
      AND d."clientId"=${clientId}::uuid
    LEFT JOIN LATERAL (
      SELECT t.content FROM "NativeOperationalJournalTransition" t
      WHERE t."firmId"=d."firmId" AND t."clientId"=d."clientId" AND t."journalId"=d.id AND t.action IN ('EDIT','REWORK')
      ORDER BY t."resultRevision" DESC LIMIT 1
    ) c ON TRUE`;
    const result = pages[0];
    if (!result || !Array.isArray(result.journals)) throw blocked();
    return { ...support, clientId, periodId: target, status: selected, page, pageSize, totalJournals: result.size,
      bookkeepingActive: !!authority.mandateId, journals: result.journals };
  });
}

type Journal = Awaited<ReturnType<typeof readJournal>>;
async function previewJournal(tx: Tx, actor: Actor, clientId: string, journal: Journal) {
  const rows = await tx.$queryRaw<{ preview: Prisma.JsonValue }[]>`
    SELECT public.native_operational_journal_preview(${actor.firmId}::uuid,${clientId}::uuid,
      ${journal.row.id}::uuid,${actor.userId}::uuid,${BigInt(actor.generation)}::bigint) AS preview`;
  const proof = rows[0]?.preview;
  if (!proof || typeof proof !== 'object' || Array.isArray(proof) || typeof proof['digest'] !== 'string' ||
      proof['journalId'] !== journal.row.id || proof['revision'] !== journal.revision.toString() ||
      proof['status'] !== journal.status || !isDeepStrictEqual(proof['lines'], journal.content.lines)) throw blocked();
  // JSONB reorders object keys. Return the exact verified line fields in the displayed order.
  return { ...proof, digest: proof['digest'], lines: journal.content.lines };
}

export async function readNativeJournalProof(actor: Actor, clientId: string, id: string, operation: 'PREVIEW' | 'SNAPSHOTS') {
  return withJournalRead(actor, clientId, async (tx, authority) => {
    const journal = await readJournal(tx, actor, clientId, id);
    if (journal.row.periodId !== authority.period?.id) throw deny();
    if (operation === 'PREVIEW') {
      if (!authority.reviewer && journal.row.actorId !== actor.userId) throw deny();
      if (!authority.mandateId) throw blocked();
      return previewJournal(tx, actor, clientId, journal);
    }
    const rows = await tx.nativeOperationalJournalTransition.findMany({
      where: { firmId: actor.firmId, clientId, journalId: id, action: 'SUBMIT' },
      orderBy: { resultRevision: 'asc' }, select: { snapshot: true, resultRevision: true }, take: 101,
    });
    if (rows.length > 100) throw blocked();
    return rows.map(({ snapshot, resultRevision }) => {
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
          snapshot['journalId'] !== id || snapshot['clientId'] !== clientId ||
          snapshot['revision'] !== resultRevision.toString()) throw blocked();
      return snapshot;
    });
  });
}

const reviewFields = { revision: z.string().regex(/^[1-9]\d{0,18}$/).refine(raw => BigInt(raw) <= 9223372036854775807n)
  .transform(raw => BigInt(raw)), reviewed: z.literal(true) };
const submissions = z.strictObject({ ...reviewFields, previewDigest: z.string().regex(/^[a-f0-9]{64}$/) });
const returns = z.strictObject({ ...reviewFields, reason: trim(2000) });
const corrections = z.strictObject({ ...reviewFields, ...contentFields });

export async function changeNativeJournal(actor: Actor, clientId: string, journalId: string,
  action: 'SUBMIT' | 'RETURN' | 'EDIT' | 'REWORK', input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true)
    throw new UiError(400, 'request.invalid');
  const data = (action === 'SUBMIT' ? submissions : action === 'RETURN' ? returns : corrections).safeParse(input);
  if (!data.success) throw invalid();
  const command = data.data;
  const mode = action === 'RETURN' ? 'review' : 'draft';
  const initial = await access(db, actor, clientId, mode);
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const authority = await access(tx, actor, clientId, mode);
    const seat = mode === 'review' ? authority.reviewer : authority.writer;
    const journal = await readJournal(tx, actor, clientId, journalId);
    const { row, revision, status } = journal;
    const period = authority.period;
    if (!seat || !period || period.id !== row.periodId || (mode === 'review') === (row.actorId === actor.userId)) throw deny();
    if (!authority.mandateId) throw blocked();
    if (command.revision !== revision || !isDeepStrictEqual(authority, initial)) throw stale();
    if (row.reversalOriginId && (action === 'EDIT' || action === 'REWORK')) throw blocked();
    const event = { id: randomUUID(), firmId: actor.firmId, clientId, journalId, chartVersionId: row.chartVersionId,
      actorId: actor.userId, actorEpoch: BigInt(actor.generation), mandateId: authority.mandateId, authorityEngagementId: seat,
      action, sourceRevision: revision, sourceStatus: status, resultRevision: revision + 1n };
    if ('previewDigest' in command) {
      if (status === 'SUBMITTED') return { accepted: true };
      if (!['DRAFT','RETURNED'].includes(status)) throw blocked();
      const preview = await previewJournal(tx, actor, clientId, journal);
      if (preview['digest'] !== command.previewDigest) throw stale();
      await tx.nativeOperationalJournalTransition.create({ data: {
        ...event, status: 'SUBMITTED', previewDigest: command.previewDigest,
      } });
    } else if ('reason' in command) {
      if (status !== 'SUBMITTED') throw stale();
      await tx.nativeOperationalJournalTransition.create({ data: { ...event, status: 'RETURNED', reason: command.reason } });
    } else {
      if ((action === 'EDIT' && status !== 'DRAFT') || (action === 'REWORK' && status !== 'RETURNED')) throw stale();
      const { postingDate, description, lines } = command;
      if (!calculateClientOperationalJournal(lines).valid) throw invalid();
      if (postingDate < period.startDate || postingDate > period.endDate) throw blocked();
      const chart = await chartForDraft(tx, { firmId: actor.firmId, clientId }, postingDate, lines);
      if (chart.chartVersionId !== row.chartVersionId || chart.chartPublicationDigest !== row.chartPublicationDigest) throw blocked();
      await tx.nativeOperationalJournalTransition.create({ data: {
        ...event, status: 'DRAFT', content: { postingDate: uiDate(postingDate), description, lines },
      } });
    }
    if (!isDeepStrictEqual(authority, await access(tx, actor, clientId, mode))) throw deny();
    if (action === 'SUBMIT') return { accepted: true };
    return action === 'RETURN' ? { returned: true } : { id: journalId };
  }, { isolationLevel: 'ReadCommitted' });
}

const postInput = submissions.extend({ commandId: idText.refine(value => value !== '00000000-0000-0000-0000-000000000000'),
  reason: trim(2000) });
const postingEnabled = () => process.env['AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED'] === 'true';

async function recordedPost(tx: Tx, actor: Actor, clientId: string, commandId: string, onlyMine: boolean) {
  const row = await tx.nativeOperationalJournalTransition.findFirst({ where: { firmId: actor.firmId, clientId,
    commandId, action: 'POST', status: 'POSTED', ...(onlyMine ? { actorId: actor.userId } : {}) },
    select: { journalId: true, actorId: true, sourceRevision: true, resultRevision: true,
      intentHash: true, previewDigest: true, createdAt: true } });
  if (!row) return null;
  if (!row.previewDigest || !row.intentHash || row.sourceRevision + 1n !== row.resultRevision) throw blocked();
  return { commandId, clientId, journalId: row.journalId, actorUserId: row.actorId,
    submittedRevision: row.sourceRevision.toString(), postedRevision: row.resultRevision.toString(),
    previewDigest: row.previewDigest, intentHash: row.intentHash, recordedAt: row.createdAt.toISOString(),
    status: 'POSTED', invoiceOrigin: null };
}

export async function nativeJournalPostReceipt(actor: Actor, clientId: string, commandId: string) {
  const invoice = await nativeInvoicePostingReceipt(actor, clientId, commandId);
  if (invoice) return invoice;
  return withJournalRead(actor, clientId, async (tx, authority) => {
    if (!authority.poster) throw deny();
    const receipt = await recordedPost(tx, actor, clientId, commandId, true);
    if (!receipt) throw new UiError(404, 'command.receipt-not-found');
    return receipt;
  });
}

export async function postNativeJournal(actor: Actor, clientId: string, journalId: string, input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true)
    throw new UiError(400, 'request.invalid');
  const parsed = postInput.safeParse(input);
  if (!parsed.success) throw invalid();
  const { commandId, revision, previewDigest, reason } = parsed.data;
  const initial = await access(db, actor, clientId, 'review');
  if (!initial.poster) throw deny();
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const authority = await access(tx, actor, clientId, 'review');
    if (!authority.poster) throw deny();
    const [intent] = await tx.$queryRaw<{ hash: string }[]>`
      SELECT public.native_operational_journal_post_intent(${actor.firmId}::uuid,${clientId}::uuid,
        ${journalId}::uuid,${actor.userId}::uuid,${revision}::bigint,${reason}::text,${previewDigest}::text) AS hash`;
    if (!intent?.hash) throw blocked();
    const prior = await recordedPost(tx, actor, clientId, commandId, false);
    if (prior) {
      if (prior.journalId !== journalId || prior.actorUserId !== actor.userId || prior.intentHash !== intent.hash) throw duplicate();
      return prior;
    }
    if (await tx.nativeOperationalInvoiceApproval.findFirst({
      where: {firmId: actor.firmId, clientId, commandId}, select: { id: true },
    })) throw duplicate();
    if (!postingEnabled() || !authority.mandateId || authority.openingPending) throw blocked();
    const journal = await readJournal(tx, actor, clientId, journalId);
    if (journal.row.actorId === actor.userId || journal.row.periodId !== authority.period?.id) throw deny();
    if (journal.status === 'POSTED') throw duplicate();
    if (journal.status !== 'SUBMITTED' || journal.revision !== revision || !isDeepStrictEqual(authority, initial)) throw stale();
    const preview = await previewJournal(tx, actor, clientId, journal);
    if (preview['digest'] !== previewDigest) throw stale();
    // One immutable fact stores the approval, client-local posting sequence, command
    // receipt and exact ledger snapshot. No external system or firm/practice journal.
    await tx.nativeOperationalJournalTransition.create({ data: { id: randomUUID(), firmId: actor.firmId, clientId,
      journalId, chartVersionId: journal.row.chartVersionId, mandateId: authority.mandateId, actorId: actor.userId,
      actorEpoch: BigInt(actor.generation), authorityEngagementId: authority.poster, action: 'POST',
      sourceRevision: revision, sourceStatus: journal.status, resultRevision: revision + 1n, status: 'POSTED',
      commandId, intentHash: intent.hash, previewDigest, reason } });
    const receipt = await recordedPost(tx, actor, clientId, commandId, true);
    if (!receipt || receipt.intentHash !== intent.hash) throw blocked();
    if (!isDeepStrictEqual(authority, await access(tx, actor, clientId, 'review'))) throw deny();
    return receipt;
  }, { isolationLevel: 'ReadCommitted' });
}

export async function nativeLedgerPeriod(actor: Actor, clientId: string, query: unknown) {
  return withJournalRead(actor, clientId, async (tx, authority) => {
    const period = authority.period;
    if (!period) throw deny();
    if (!authority.mandateId) throw blocked();
    return readNativeOperationalLedger(tx, { firmId: actor.firmId, clientId, periodId: period.id,
      periodCode: period.periodCode, basis: period.basis, currency: period.currency, startDate: period.startDate,
      endDate: period.endDate, bookkeepingActive: true }, query);
  });
}

async function journalReversal(tx: Tx, actor: Actor, clientId: string, journal: Journal) {
  const scope = { firmId: actor.firmId, clientId };
  const links = await tx.nativeOperationalJournalReversal.findMany({
    where: { ...scope, OR: [{ originalJournalId: journal.row.id }, { reversalJournalId: journal.row.id }] }, take: 2,
  });
  const link = links[0];
  if (!link) {
    if (journal.row.reversalOriginId) throw blocked();
    return { reversalOf: null, reversedBy: null };
  }
  const isReversal = link.reversalJournalId === journal.row.id;
  if (links.length !== 1 || (isReversal ? link.id !== journal.row.reversalOriginId || link.actorId !== journal.row.actorId :
    journal.status !== 'POSTED' || journal.revision !== link.originalPostedRevision || journal.row.reversalOriginId)) throw blocked();
  const reversal = isReversal ? journal : await readJournal(tx, actor, clientId, link.reversalJournalId);
  if (reversal.row.reversalOriginId !== link.id || reversal.row.actorId !== link.actorId ||
      reversal.row.periodId !== journal.row.periodId) throw blocked();
  const reference = { originalJournalId: link.originalJournalId, reversalJournalId: link.reversalJournalId,
    originalRevision: link.originalPostedRevision.toString(), reason: link.reason, evidenceReference: link.evidenceReference,
    preparedByUserId: link.actorId, preparedAt: link.createdAt.toISOString(), reversalStatus: reversal.status };
  return { reversalOf: isReversal ? reference : null, reversedBy: isReversal ? null : reference };
}

const reversalCommand = z.strictObject({ ...reviewFields, periodId: idText, journalNumber: trim(100),
  postingDate: contentFields.postingDate, reason: trim(2000), evidenceReference: trim(1000) });
const originalPosting = z.strictObject({ source: z.literal('NATIVE_JOURNAL'), journalId: idText, periodId: idText,
  postRevision: z.string(), journalNumber: trim(100), journalDescription: trim(1000), postingDate: z.iso.date(),
  currency: z.string(), lines: renderedContent.shape.lines });

// The retained POST, rather than the original draft or any caller-supplied lines, is the reversal source.
export async function reverseNativeJournal(actor: Actor, clientId: string, journalId: string, input: unknown) {
  if (!input || typeof input !== 'object' || !('reviewed' in input) || input.reviewed !== true)
    throw new UiError(400, 'request.invalid');
  const parsed = reversalCommand.safeParse(input);
  if (!parsed.success) throw invalid();
  const { revision, periodId, journalNumber, postingDate, reason, evidenceReference } = parsed.data;
  const scope = { firmId: actor.firmId, clientId };
  const initial = await access(db, actor, clientId, 'draft');
  if (!initial.reverser) throw deny();
  return db.$transaction(async tx => {
    await lockNativeClient(tx, actor, clientId);
    const authority = await access(tx, actor, clientId, 'draft');
    const { reverser, mandateId, period, profile } = authority;
    if (!reverser || !period || period.id !== periodId) throw deny();
    const journal = await readJournal(tx, actor, clientId, journalId);
    if (journal.row.periodId !== periodId) throw deny();
    if (journal.row.reversalOriginId || !postingEnabled() || !mandateId) throw blocked();
    if (revision !== journal.revision || !isDeepStrictEqual(initial, authority)) throw stale();
    if (journal.status !== 'POSTED' || postingDate < period.startDate || postingDate > period.endDate) throw blocked();
    const [intent] = await tx.$queryRaw<{ hash: string }[]>`
      SELECT public.native_operational_journal_reversal_intent(${actor.firmId}::uuid,${clientId}::uuid,
        ${journalId}::uuid,${actor.userId}::uuid,${revision}::bigint,${periodId}::uuid,${journalNumber}::text,
        ${postingDate}::date,${reason}::text,${evidenceReference}::text) AS hash`;
    if (!intent?.hash) throw blocked();
    const prior = await tx.nativeOperationalJournalReversal.findFirst({ where: { ...scope, originalJournalId: journalId } });
    if (prior) {
      if (prior.actorId !== actor.userId || prior.intentHash !== intent.hash) throw duplicate();
      return { id: prior.reversalJournalId };
    }
    if (await tx.nativeOperationalJournalDraft.count({ where: { ...scope, periodId, journalNumber } })) throw duplicate();
    const receipt = await tx.nativeOperationalJournalTransition.findFirst({ where: { ...scope, journalId,
      action: 'POST', status: 'POSTED', resultRevision: revision }, select: { ledgerSnapshot: true, commandId: true } });
    const retained = originalPosting.safeParse(receipt?.ledgerSnapshot);
    if (!receipt?.commandId || !retained.success) throw blocked();
    const proof = retained.data;
    if (proof.journalId !== journalId || proof.periodId !== periodId || proof.currency !== period.currency ||
        proof.postRevision !== revision.toString() || proof.journalNumber !== journal.row.journalNumber ||
        proof.journalDescription !== journal.content.description || proof.postingDate !== journal.content.postingDate ||
        !isDeepStrictEqual(proof.lines, journal.content.lines)) throw blocked();
    const { chartVersionId, chartPublicationDigest, byCode } = await chartForDraft(tx, scope, postingDate, proof.lines);
    if (chartVersionId !== journal.row.chartVersionId || chartPublicationDigest !== journal.row.chartPublicationDigest ||
        proof.lines.some(line => byCode.get(line.accountCode)?.id !== line.accountId ||
          byCode.get(line.accountCode)?.accountName !== line.accountName)) throw blocked();
    const id = randomUUID(), linkId = randomUUID();
    const origin = { ...scope, mandateId, actorId: actor.userId, actorEpoch: BigInt(actor.generation), authorityEngagementId: reverser };
    await tx.nativeOperationalJournalDraft.create({ data: { ...origin, id, periodId, journalNumber, postingDate,
      description: 'Reversal of ' + proof.journalNumber, nativeProfileId: profile.profileId, profileRevision: 1n,
      chartVersionId, chartPublicationDigest, currency: period.currency, lineCount: proof.lines.length, reversalOriginId: linkId } });
    await tx.nativeOperationalJournalDraftLine.createMany({ data: proof.lines.map(line => ({
      ...scope, id: randomUUID(), journalId: id, chartVersionId, ...line, debit: line.credit, credit: line.debit,
    })) });
    await tx.nativeOperationalJournalReversal.create({ data: { ...origin, id: linkId,
      originalJournalId: journalId, reversalJournalId: id, originalPostCommandId: receipt.commandId,
      originalPostedRevision: revision, intentHash: intent.hash, reason, evidenceReference } });
    if (!isDeepStrictEqual(authority, await access(tx, actor, clientId, 'draft'))) throw deny();
    return { id };
  }, { isolationLevel: 'ReadCommitted' });
}
