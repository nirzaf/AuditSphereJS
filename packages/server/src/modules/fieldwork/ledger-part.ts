import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { reconcileLedgerParts } from './ledger-stage.js';
import { GL_STREAM_FLAGS, LedgerRefusal } from './ledger-csv.js';
import { assessLedgerPart, insertLedgerRows } from './ledger-upload.js';
import { parseLedgerUpload } from './period-parser.js';
import { lockIntake, requireIntakeScope, type IntakeForm } from './period-ui.js';

const count = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number);
const declaration = z.strictObject({
  streamId: z.uuid().transform(value => value.toLowerCase()),
  partNumber: z.string().regex(/^(0|[1-9]\d{0,3})$/).transform(Number),
  expectedParts: count, expectedJournals: count, expectedLines: count,
}).refine(d => d.partNumber < d.expectedParts && d.expectedParts <= 10000 &&
  d.expectedParts <= d.expectedJournals && d.expectedJournals <= Math.min(100000, d.expectedParts * 1000) &&
  d.expectedJournals <= d.expectedLines && d.expectedLines <= Math.min(500000, d.expectedParts * 5000));

const stale = () => new UiError(409, 'revision.stale', 'Check the GL stream, reviewed context and next part number.');

function contextDigest(binding: Awaited<ReturnType<typeof assessLedgerPart>>['binding'], entity: string,
  expected: Pick<z.infer<typeof declaration>, 'expectedParts' | 'expectedJournals' | 'expectedLines'>) {
  return createHash('sha256').update(JSON.stringify({
    ...binding, fileSha256: undefined, normalizedDatasetDigest: undefined, entity, ...expected,
  })).digest('hex');
}

export async function stageLedgerPart(actor: StaffSessionActor, id: string, query: unknown, read: () => Promise<IntakeForm>) {
  const scope = await requireIntakeScope(db, actor, id, true, 'general-ledger');
  const parsed = declaration.safeParse(query);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Invalid GL stream declaration.');
  const { streamId, partNumber, ...expected } = parsed.data;
  const owner = { ...scope, actorId: actor.userId };
  const stream = { ...owner, streamId };
  const input = await read();
  try {
    const file = await parseLedgerUpload(input.filename, input.bytes, input.signal);
    if (input.reviewed !== 'true' || file.fileSha256 !== input.fileSha256) throw stale();
    const value = await db.$transaction(async tx => {
      await lockIntake(tx, actor, scope);
      input.signal.throwIfAborted();
      await requireIntakeScope(tx, actor, id, true, 'general-ledger');
      const { binding, review } = await assessLedgerPart(tx, actor, scope, file);
      if (review.revision !== input.revision || !review.canImport) throw stale();
      const contextHash = contextDigest(binding, file.entity, expected);
      const first = await tx.clientLedgerPart.findFirst({ where: { ...stream, partNumber: 0 }, select: { contextHash: true } });
      if (first && first.contextHash !== contextHash) throw stale();
      const prior = await tx.clientLedgerPart.findFirst({ where: { ...stream, partNumber },
        select: { reviewRevision: true, fileSha256: true, chunkDigest: true } });
      const summary = await tx.clientLedgerPart.aggregate({ where: stream, _count: true, _sum: { journalCount: true, lineCount: true } });
      const receivedParts = partNumber + 1;
      const receipt = { streamId, partNumber, receivedParts, fileSha256: file.fileSha256, chunkDigest: file.chunkDigest };
      if (prior) {
        if (prior.reviewRevision !== review.revision || prior.fileSha256 !== file.fileSha256 || prior.chunkDigest !== file.chunkDigest) throw stale();
        return receipt;
      }
      if (partNumber !== summary._count || (partNumber > 0 && !first)) throw stale();
      const remaining = expected.expectedParts - receivedParts;
      const journals = expected.expectedJournals - (summary._sum.journalCount ?? 0) - review.journalCount;
      const lines = expected.expectedLines - (summary._sum.lineCount ?? 0) - review.lineCount;
      if (journals < remaining || journals > remaining * 1000 || lines < journals || lines > remaining * 5000)
        throw new LedgerRefusal('GL part does not fit the remaining declared counts.');
      const used = await tx.clientLedgerPart.aggregate({ where: owner, _sum: { byteCount: true } });
      if ((used._sum.byteCount ?? 0) + input.bytes.length > 100_000_000)
        throw new LedgerRefusal('The 100 MB staging allowance for this user and engagement is full.');
      await tx.clientLedgerPart.create({ data: {
        ...stream, ...expected, partNumber, contextHash, reviewRevision: review.revision, fileSha256: file.fileSha256,
        chunkDigest: file.chunkDigest, journalCount: review.journalCount, lineCount: review.lineCount,
        content: new Uint8Array(input.bytes), byteCount: input.bytes.length,
      }, select: { partNumber: true } });
      await tx.auditEvent.create({ data: { engagementId: id, actorId: actor.userId, action: 'CLIENT_LEDGER_PART_STAGED',
        resourceType: 'ClientLedgerPart', resourceId: streamId, resourceVersion: receivedParts,
        payload: { ...receipt, ...expected, contextHash, revision: review.revision } } });
      input.signal.throwIfAborted();
      return receipt;
    }, { timeout: 30000 });
    await requireIntakeScope(db, actor, id, true, 'general-ledger');
    return { value };
  } catch (error) {
    if (error instanceof LedgerRefusal) throw new UiError(400, 'import.rejected', error.message);
    throw error;
  }
}

// Progress is private to the uploader. Receiving all parts is not a validation or publication decision.
export async function ledgerStageProgress(actor: StaffSessionActor, id: string, streamId: string) {
  const scope = await requireIntakeScope(db, actor, id, true, 'general-ledger');
  const last = await db.clientLedgerPart.findFirst({
    where: { ...scope, actorId: actor.userId, streamId }, orderBy: { partNumber: 'desc' },
    select: { partNumber: true, expectedParts: true, expectedLines: true, expectedJournals: true, fileSha256: true },
  });
  if (!last) throw new UiError(403, 'scope.denied', 'Access denied.');
  await requireIntakeScope(db, actor, id, true, 'general-ledger');
  return { value: { streamId, receivedParts: last.partNumber + 1, expectedParts: last.expectedParts,
    expectedLines: last.expectedLines, expectedJournals: last.expectedJournals, lastFileSha256: last.fileSha256 } };
}

// Preview uses short reads. Publication repeats the same checks under the intake lock.
type Publication = { tx: Prisma.TransactionClient; batchId: string; revision: string;
  rawFileSha256: string; normalizedDatasetDigest: string };

async function reconcileStored(actor: StaffSessionActor, id: string, streamId: string, signal: AbortSignal,
  publication?: Publication) {
  const client = publication?.tx ?? db;
  const scope = await requireIntakeScope(client, actor, id, true, 'general-ledger');
  const stream = { ...scope, actorId: actor.userId, streamId };
  const first = await client.clientLedgerPart.findFirst({ where: { ...stream, partNumber: 0 },
    select: { expectedParts: true, expectedJournals: true, expectedLines: true, contextHash: true } });
  if (!first) throw new UiError(403, 'scope.denied', 'Access denied.');
  const { expectedParts, expectedJournals, expectedLines, contextHash } = first;
  const expected = { expectedParts, expectedJournals, expectedLines };
  if (await client.clientLedgerPart.count({ where: stream }) !== expectedParts) throw stale();

  // Derive the compact flag proof from the reviewed CSV bytes, independently
  // of the database trigger's reconstruction from the stored rows.
  const leaves: string[] = [];
  async function* checkedParts() {
    for (let number = 0; number < expectedParts; number++) {
      signal.throwIfAborted();
      await requireIntakeScope(client, actor, id, true, 'general-ledger');
      const row = await client.clientLedgerPart.findFirst({ where: { ...stream, partNumber: number } });
      if (!row || row.expectedParts !== expectedParts || row.expectedJournals !== expectedJournals ||
          row.expectedLines !== expectedLines || row.contextHash !== contextHash || row.byteCount !== row.content.length) throw stale();
      const file = await parseLedgerUpload('part.csv', row.content, signal);
      if (file.fileSha256 !== row.fileSha256 || file.chunkDigest !== row.chunkDigest) throw stale();
      const { binding, review, chartId } = publication ? await assessLedgerPart(publication.tx, actor, scope, file)
        : await db.$transaction(tx => assessLedgerPart(tx, actor, scope, file),
        { isolationLevel: 'RepeatableRead', timeout: 30000 });
      if (!review.canImport || review.revision !== row.reviewRevision || review.lineCount !== row.lineCount ||
          review.journalCount !== row.journalCount || contextDigest(binding, file.entity, expected) !== contextHash) throw stale();
      if (publication && number === 0) {
        await publication.tx.clientLedgerBatch.create({ data: {
          ...scope, id: publication.batchId, chartId, periodId: review.periodId, bookId: review.bookId,
          entity: file.entity, currency: file.currency, stagedStreamId: streamId,
          rawFileSha256: publication.rawFileSha256, normalizedDatasetDigest: publication.normalizedDatasetDigest,
          profileVersion: 'gl-stream-v2', parserVersion: file.explicitRiskMetadata ? GL_STREAM_FLAGS : 'gl-stream-v2',
          reviewRevision: publication.revision, journalCount: expectedJournals, rowCount: expectedLines,
          importedAt: new Date(), importedByUserId: actor.userId,
        } });
      }
      yield { number, file, count: review.lineCount };
      // The consumer has checked cross-part identities before it asks for another part.
      if (publication) {
        if (file.explicitRiskMetadata) {
          for (const journal of file.transactions) {
            const flags = Number(journal.isManual).toString() + Number(journal.isYearEnd);
            for (const line of journal.lines) leaves.push(createHash('sha256')
              .update(journal.stableJournalId).update('\0').update(line.stableLineId).update('\0').update(flags).digest('hex'));
          }
        }
        await insertLedgerRows(publication.tx, publication.batchId, file, signal);
      }
    }
  }

  try {
    const { parts, ...summary } = await reconcileLedgerParts({ chunks: expectedParts, journals: expectedJournals,
      lines: expectedLines }, checkedParts(), signal);
    if (publication && summary.explicitRiskMetadata) {
      if (leaves.length !== expectedLines) throw stale();
      const flagRoot = createHash('sha256').update(leaves.sort().join('')).digest('hex');
      const { batchId, rawFileSha256, normalizedDatasetDigest, revision } = publication;
      await publication.tx.clientLedgerRiskProvenance.create({ data: { ...scope, batchId, parserVersion: GL_STREAM_FLAGS,
        rawFileSha256, normalizedDatasetDigest, reviewRevision: revision, journalCount: expectedJournals,
        rowCount: expectedLines, manifest: [{ flagRoot }] } });
    }
    const revision = createHash('sha256').update(JSON.stringify({ stream, contextHash, parts, summary })).digest('hex');
    await requireIntakeScope(client, actor, id, true, 'general-ledger');
    signal.throwIfAborted();
    return { value: { streamId, ...summary, revision, receivedParts: parts.length } };
  } catch (error) {
    if (error instanceof LedgerRefusal) throw new UiError(400, 'import.rejected', error.message);
    throw error;
  }
}

export function reviewStagedLedger(actor: StaffSessionActor, id: string, streamId: string, signal: AbortSignal) {
  return reconcileStored(actor, id, streamId, signal);
}

const publishInput = z.strictObject({ reviewed: z.literal(true), revision: z.string().regex(/^[0-9a-f]{64}$/) });

export async function publishStagedLedger(actor: StaffSessionActor, id: string, streamId: string, body: unknown, signal: AbortSignal) {
  const scope = await requireIntakeScope(db, actor, id, true, 'general-ledger');
  const input = publishInput.safeParse(body);
  if (!input.success) throw new UiError(400, 'request.invalid', 'Confirm the reviewed GL stream revision.');
  const { revision } = input.data;
  const identity = { ...scope, importedByUserId: actor.userId, stagedStreamId: streamId };
  const receipt = (batchId: string, sourceHash: string) => ({ importBatchId: batchId, sourceHash, revision, importState: 'SEALED' });
  const value = await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '90s'");
    await lockIntake(tx, actor, scope);
    await requireIntakeScope(tx, actor, id, true, 'general-ledger');
    signal.throwIfAborted();
    const previous = await tx.clientLedgerBatch.findFirst({ where: identity });
    if (previous) {
      if (previous.reviewRevision !== revision || previous.importState !== 'SEALED') throw stale();
      return receipt(previous.id, previous.normalizedDatasetDigest);
    }
    const parts = await tx.clientLedgerPart.findMany({ where: { ...scope, actorId: actor.userId, streamId },
      orderBy: { partNumber: 'asc' }, select: { partNumber: true, fileSha256: true, chunkDigest: true } });
    if (!parts.length) throw new UiError(403, 'scope.denied', 'Access denied.');
    const digest = (prefix: string, key: 'fileSha256' | 'chunkDigest') => createHash('sha256')
      .update(prefix + '\n' + parts.map(p => p.partNumber + ':' + p[key]).join('\n')).digest('hex');
    const rawFileSha256 = digest('gl-import.files.v2', 'fileSha256');
    const normalizedDatasetDigest = digest('gl-import.stream.v2', 'chunkDigest');
    if (await tx.clientLedgerBatch.findFirst({ where: { ...scope, OR: [{ rawFileSha256 }, { normalizedDatasetDigest }] },
      select: { id: true } })) throw new UiError(409, 'idempotency.conflict', 'This ledger stream already has a retained source.');
    const batchId = randomUUID();
    const { value: checked } = await reconcileStored(actor, id, streamId, signal,
      { tx, batchId, revision, rawFileSha256, normalizedDatasetDigest });
    if (checked.revision !== revision || checked.normalizedDatasetDigest !== normalizedDatasetDigest) throw stale();
    await tx.clientLedgerBatch.update({ where: { id: batchId }, data: { importState: 'SEALED' } });
    await requireIntakeScope(tx, actor, id, true, 'general-ledger');
    await tx.auditEvent.create({ data: { engagementId: id, actorId: actor.userId, action: 'CLIENT_LEDGER_SEALED',
      resourceType: 'ClientLedgerBatch', resourceId: batchId, resourceVersion: 1,
      payload: { ...checked, clientId: scope.clientId, rawFileSha256, sourceHash: normalizedDatasetDigest } } });
    signal.throwIfAborted();
    return receipt(batchId, normalizedDatasetDigest);
  }, { timeout: 180000 });
  await requireIntakeScope(db, actor, id, true, 'general-ledger');
  return { value };
}
