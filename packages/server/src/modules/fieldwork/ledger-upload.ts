import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { Decimal6 } from '../../platform/decimal6.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { uiDate } from '../../platform/ui-scope.js';
import { GL_PROFILE, GL_EXPLICIT_FLAGS, ledgerDimensions, LedgerRefusal, validateLedgerFile, type LedgerFile } from './ledger-csv.js';
import { parseLedgerUpload } from './period-parser.js';
import { lockIntake, requireIntakeScope, type IntakeScope, type IntakeForm } from './period-ui.js';

type Tx = Prisma.TransactionClient;
const stale = () => new UiError(409, 'revision.stale', 'The exact GL file or reviewed context changed. Preview and review again.');
const blocked = (message: string) => new UiError(400, 'gate.blocked', message);

function summarize(file: LedgerFile) {
  let debit = Decimal6.zero(), credit = Decimal6.zero();
  const sample = [];
  for (const journal of file.transactions) {
    for (const line of journal.lines) {
      debit = debit.add(Decimal6.fromInput(line.debit));
      credit = credit.add(Decimal6.fromInput(line.credit));
      if (sample.length < 20) sample.push({
        journalId: journal.stableJournalId, lineId: line.stableLineId, postingDate: journal.postingDate,
        accountCode: line.accountCode, debit: line.debit, credit: line.credit, originalCurrency: line.originalCurrency,
        originalAmount: line.originalAmount, functionalAmount: line.functionalAmount,
      });
    }
  }
  return { debit: debit.toFixed(), credit: credit.toFixed(), journalCount: file.transactions.length, sample };
}

export async function assessLedgerPart(tx: Tx, actor: StaffSessionActor, scope: IntakeScope, file: LedgerFile) {
  const { firmId, clientId, engagementId } = scope;
  const { entity, currency, periodCode, bookCode, fileSha256, normalizedDatasetDigest } = file;
  const engagement = await tx.engagement.findFirstOrThrow({ where: { firmId, clientId, id: engagementId },
    select: { state: true, version: true, client: { select: { inputGeneration: true } } } });
  const periods = await tx.clientReportingPeriod.findMany({ where: { firmId, clientId, periodCode }, take: 2 });
  const period = periods[0];
  if (!period || periods.length !== 1) throw new LedgerRefusal("The file's reporting period is unavailable for this client.");
  const book = bookCode ? await tx.clientReportingBook.findFirst({
    where: { firmId, clientId, periodId: period.id, code: bookCode },
    select: { id: true, revision: true, code: true, basis: true, status: true, currency: true, inclusionRule: true },
  }) : null;
  const bookId = book?.id ?? null;
  if (book && book.currency !== currency) throw new LedgerRefusal('The GL currency does not match the selected reporting book.');
  if (bookCode && !book) throw new LedgerRefusal("The file's reporting book is unavailable for this client period.");
  const periodId = period.id;
  const chart = await tx.clientLedgerChart.findFirst({
    where: { firmId, clientId, status: 'APPROVED', effectiveFrom: { lte: period.endDate },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: period.startDate } }] },
    orderBy: { version: 'desc' },
    select: { id: true, status: true, publicationDigest: true, effectiveFrom: true, effectiveTo: true,
      accounts: { select: { accountCode: true, isPosting: true, status: true } } },
  });
  if (!chart?.publicationDigest) throw new LedgerRefusal('A published client chart is required before GL import.');
  const codes = await tx.clientLedgerDimension.findMany({ where: { firmId, clientId, status: 'ACTIVE' },
    orderBy: [{ dimensionType: 'asc' }, { code: 'asc' }], select: { dimensionType: true, code: true, status: true } });
  const dimensions = codes.map(d => {
    const type = Object.values(ledgerDimensions).find(t => t === d.dimensionType);
    if (!type) throw new LedgerRefusal('Unsupported client dimension.');
    return { type, code: d.code, status: d.status };
  });
  const lineCount = validateLedgerFile(file, {
    period: { code: periodCode, currency: period.currency, status: period.status,
      startDate: uiDate(period.startDate), endDate: uiDate(period.endDate) },
    chart: { status: chart.status, effectiveFrom: uiDate(chart.effectiveFrom), effectiveTo: uiDate(chart.effectiveTo) || null,
      accounts: chart.accounts.map(a => ({ code: a.accountCode, isPosting: a.isPosting, status: a.status })) },
    dimensions, book,
  });
  const existing = await tx.clientLedgerBatch.findFirst({ where: { ...scope, rawFileSha256: fileSha256 } });
  if (existing && (existing.periodId !== periodId || existing.bookId !== bookId || existing.entity !== entity || existing.currency !== currency ||
      existing.normalizedDatasetDigest !== normalizedDatasetDigest || existing.profileVersion !== GL_PROFILE))
    throw new UiError(409, 'idempotency.conflict', 'The exact file already has a different persisted source context. Resolve it before another import.');
  const equivalent = !existing && await tx.clientLedgerBatch.count({ where: { ...scope, periodId, normalizedDatasetDigest } });
  const frozen = await tx.engagementHold.count({ where: { ...scope, releasedAt: null } }) > 0;
  const blocker = frozen ? 'The engagement file is frozen. An approved amendment is required.' :
    existing ? 'This exact file already has a retained source. Inspect it; do not import it again.' :
    equivalent ? 'Equivalent normalized GL rows already exist with different file bytes. Resolve the source identity rather than creating a duplicate.' : null;
  // Existing raw bytes keep their original parser provenance on every retry. In
  // particular, reading an old file with a newer parser cannot upgrade it in place.
  const parserVersion = existing?.parserVersion ?? (file.explicitRiskMetadata ? GL_EXPLICIT_FLAGS : GL_PROFILE);
  if (parserVersion !== GL_PROFILE && (parserVersion !== GL_EXPLICIT_FLAGS || !file.explicitRiskMetadata)) throw stale();
  // Bind all reviewed inputs. Receipt creation must not invalidate an exact, concurrent retry.
  const binding = {
    profile: GL_PROFILE, ...(parserVersion === GL_EXPLICIT_FLAGS && { parserVersion }), firmId, clientId, engagementId, userId: actor.userId, generation: actor.generation,
    state: engagement.state, version: engagement.version, clientGeneration: String(engagement.client.inputGeneration), frozen,
    fileSha256, normalizedDatasetDigest, periodId, periodCode, start: period.startDate, end: period.endDate,
    currency, basis: period.basis, status: period.status, periodRevision: String(period.revision),
    book: book ? { ...book, revision: String(book.revision) } : null,
    chartId: chart.id, digest: chart.publicationDigest, dimensions,
  };
  const revision = createHash('sha256').update(JSON.stringify(binding)).digest('hex');
  return { binding, chartId: chart.id, parserVersion, review: {
    clientId, engagementId, periodId, periodCode, bookId, bookCode, entity, currency, fileSha256, revision,
    ...summarize(file), lineCount, importBatchId: existing?.id ?? null, importState: existing?.importState ?? null,
    sourceHash: existing?.normalizedDatasetDigest ?? null, canImport: !blocker, blocker,
  } };
}

export async function insertLedgerRows(tx: Tx, id: string, file: LedgerFile, signal: AbortSignal) {
  const lines: Prisma.ClientLedgerLineCreateManyInput[] = [];
  const journals = file.transactions.map(({ lines: postings, postingDate, documentDate, serviceDate, ...header }) => {
    const journalId = randomUUID();
    for (const line of postings) lines.push({ ...line, id: randomUUID(), journalId, batchId: id });
    return { ...header, batchId: id, id: journalId, postingDate: new Date(postingDate),
      documentDate: documentDate ? new Date(documentDate) : null, serviceDate: serviceDate ? new Date(serviceDate) : null };
  });
  await tx.clientLedgerJournal.createMany({ data: journals });
  for (let start = 0; start < lines.length; start += 500) {
    signal.throwIfAborted();
    await tx.clientLedgerLine.createMany({ data: lines.slice(start, start + 500) });
  }
}

async function persist(tx: Tx, actor: StaffSessionActor, scope: IntakeScope, file: LedgerFile,
  plan: Awaited<ReturnType<typeof assessLedgerPart>>, signal: AbortSignal) {
  signal.throwIfAborted();
  const { chartId, review, parserVersion } = plan;
  const id = randomUUID();
  await tx.clientLedgerBatch.create({ data: {
    ...scope, id, chartId, periodId: review.periodId, bookId: review.bookId, entity: file.entity, currency: file.currency,
    rawFileSha256: file.fileSha256, normalizedDatasetDigest: file.normalizedDatasetDigest,
    profileVersion: GL_PROFILE, parserVersion, reviewRevision: review.revision,
    journalCount: review.journalCount, rowCount: review.lineCount, importedAt: new Date(), importedByUserId: actor.userId,
  } });
  await insertLedgerRows(tx, id, file, signal);
  if (parserVersion === GL_EXPLICIT_FLAGS) {
    const manifest = file.transactions.flatMap(({ stableJournalId, isManual, isYearEnd, lines: rows }) =>
      rows.map(({ stableLineId }) => ({ stableLineId, stableJournalId, isManual, isYearEnd })));
    await tx.clientLedgerRiskProvenance.create({ data: { ...scope, batchId: id, parserVersion,
      rawFileSha256: file.fileSha256, normalizedDatasetDigest: file.normalizedDatasetDigest,
      reviewRevision: review.revision, journalCount: review.journalCount, rowCount: review.lineCount, manifest } });
  }
  await requireIntakeScope(tx, actor, scope.engagementId, true, 'general-ledger');
  await tx.clientLedgerBatch.update({ where: { id }, data: { importState: 'SEALED' } });
  await tx.auditEvent.create({ data: {
    engagementId: scope.engagementId, actorId: actor.userId, action: 'CLIENT_LEDGER_SEALED', resourceType: 'ClientLedgerBatch',
    resourceId: id, resourceVersion: 1, payload: { clientId: scope.clientId, periodId: review.periodId, bookId: review.bookId, chartId,
      revision: review.revision, fileSha256: file.fileSha256, sourceHash: file.normalizedDatasetDigest,
      journalCount: review.journalCount, rowCount: review.lineCount },
  } });
}

export async function ledgerUpload(actor: StaffSessionActor, id: string, write: boolean, read: () => Promise<IntakeForm>) {
  const scope = await requireIntakeScope(db, actor, id, write, 'general-ledger');
  const input = await read();
  try {
    const file = await parseLedgerUpload(input.filename, input.bytes, input.signal);
    input.signal.throwIfAborted();
    const observe = () => db.$transaction(tx => assessLedgerPart(tx, actor, scope, file),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 });
    const initial = await observe();
    const value = write ? await db.$transaction(async tx => {
      await lockIntake(tx, actor, scope);
      input.signal.throwIfAborted();
      await requireIntakeScope(tx, actor, id, true, 'general-ledger');
      const plan = await assessLedgerPart(tx, actor, scope, file);
      const { review } = plan;
      if (input.reviewed !== 'true' || input.fileSha256 !== file.fileSha256 ||
          input.revision !== review.revision || initial.review.revision !== review.revision) throw stale();
      if (review.importBatchId) {
        if (review.importState !== 'SEALED') throw blocked('The existing source is unsealed. Reconcile its import before proceeding.');
        return review;
      }
      if (review.blocker) throw blocked(review.blocker);
      await persist(tx, actor, scope, file, plan, input.signal);
      const result = await assessLedgerPart(tx, actor, scope, file);
      if (result.review.revision !== review.revision || result.review.importState !== 'SEALED') throw stale();
      input.signal.throwIfAborted();
      return result.review;
    }, { timeout: 60000 }) : (await observe()).review;
    if (value.revision !== initial.review.revision) throw stale();
    await requireIntakeScope(db, actor, id, write, 'general-ledger');
    return { value };
  } catch (error) {
    if (error instanceof LedgerRefusal) throw new UiError(400, 'import.rejected', error.message);
    throw error;
  }
}
