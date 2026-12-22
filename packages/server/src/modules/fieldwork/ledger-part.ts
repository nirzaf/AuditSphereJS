import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { reconcileLedgerParts } from './ledger-stage.js';
import { LedgerRefusal } from './ledger-csv.js';
import { assessLedgerPart } from './ledger-upload.js';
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

// Keep database reads short. The parser worker runs outside any open database transaction.
export async function reviewStagedLedger(actor: StaffSessionActor, id: string, streamId: string, signal: AbortSignal) {
  const scope = await requireIntakeScope(db, actor, id, true, 'general-ledger');
  const stream = { ...scope, actorId: actor.userId, streamId };
  const first = await db.clientLedgerPart.findFirst({ where: { ...stream, partNumber: 0 },
    select: { expectedParts: true, expectedJournals: true, expectedLines: true, contextHash: true } });
  if (!first) throw new UiError(403, 'scope.denied', 'Access denied.');
  const { expectedParts, expectedJournals, expectedLines, contextHash } = first;
  const expected = { expectedParts, expectedJournals, expectedLines };
  if (await db.clientLedgerPart.count({ where: stream }) !== expectedParts) throw stale();

  async function* checkedParts() {
    for (let number = 0; number < expectedParts; number++) {
      signal.throwIfAborted();
      await requireIntakeScope(db, actor, id, true, 'general-ledger');
      const row = await db.clientLedgerPart.findFirst({ where: { ...stream, partNumber: number } });
      if (!row || row.expectedParts !== expectedParts || row.expectedJournals !== expectedJournals ||
          row.expectedLines !== expectedLines || row.contextHash !== contextHash || row.byteCount !== row.content.length) throw stale();
      const file = await parseLedgerUpload('part.csv', row.content, signal);
      if (file.fileSha256 !== row.fileSha256 || file.chunkDigest !== row.chunkDigest) throw stale();
      const { binding, review } = await db.$transaction(tx => assessLedgerPart(tx, actor, scope, file),
        { isolationLevel: 'RepeatableRead', timeout: 30000 });
      if (!review.canImport || review.revision !== row.reviewRevision || review.lineCount !== row.lineCount ||
          review.journalCount !== row.journalCount || contextDigest(binding, file.entity, expected) !== contextHash) throw stale();
      yield { number, file, count: review.lineCount };
    }
  }

  try {
    const { parts, ...summary } = await reconcileLedgerParts({ chunks: expectedParts, journals: expectedJournals,
      lines: expectedLines }, checkedParts(), signal);
    const revision = createHash('sha256').update(JSON.stringify({ stream, contextHash, parts, summary })).digest('hex');
    await requireIntakeScope(db, actor, id, true, 'general-ledger');
    signal.throwIfAborted();
    return { value: { streamId, ...summary, revision, receivedParts: parts.length } };
  } catch (error) {
    if (error instanceof LedgerRefusal) throw new UiError(400, 'import.rejected', error.message);
    throw error;
  }
}
