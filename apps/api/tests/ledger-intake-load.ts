import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';

type Review = { revision: string; fileSha256: string };
type Upload = (action: string, file: string, review?: Review) => Promise<Response>;

function ledgerCsv(header: string, journals: number, debits: 1 | 4, splitLast = false, offset = 0) {
  const credit = debits === 4 ? '4.000004' : '1.000001';
  const rows = [header];
  for (let j = offset + 1; j <= offset + journals; j++) {
    const prefix = `2025,HQ,QAR,LOAD-${j},`;
    const suffix = `,DOC-${j},2025-05-01,ERP,Staff,`;
    for (let i = 1; i <= debits; i++) {
      if (splitLast && j === journals && i === debits) {
        rows.push(`${prefix}SPLIT-A${suffix}001,1,0,QAR,1,1,QA,,true,false`,
          `${prefix}SPLIT-B${suffix}001,0.000001,0,QAR,0.000001,0.000001,QA,,true,false`);
        continue;
      }
      rows.push(`${prefix}D-${j}-${i}${suffix}001,1.000001,0,QAR,1.000001,1.000001,QA,,true,false`);
    }
    rows.push(`${prefix}C-${j}${suffix}003,0,${credit},QAR,-${credit},-${credit},QA,,true,false`);
  }
  return rows.join('\n');
}

export async function exerciseLedgerLoad(engagementId: string, header: string, upload: Upload) {
  const { db } = await import('@auditsphere/server');
  // Hit both interactive limits with balanced journals and explicit risk flags.
  const file = ledgerCsv(header, 1000, 4);
  const fileSha256 = createHash('sha256').update(file).digest('hex');
  const before = await db.clientLedgerBatch.count({ where: { engagementId } });
  for (const [csv, reason] of [[ledgerCsv(header, 1000, 4, true), /5,000 data rows/],
    [ledgerCsv(header, 1001, 1), /1,000 journals/]] as const) {
    const over = await upload('preview', csv);
    assert.equal(over.status, 400);
    assert.match(await over.text(), reason);
  }
  const request = async (action: string, review?: Review) => {
    const response = await upload(action, file, review);
    assert.equal(response.status, 200, await response.clone().text());
    const { value } = await response.json();
    assert.equal(value.fileSha256, fileSha256);
    assert.deepEqual([value.journalCount, value.lineCount, value.debit, value.credit],
      [1000, 5000, '4000.004000', '4000.004000']);
    return value;
  };
  const start = performance.now();
  const preview = await request('preview');
  assert.equal(preview.canImport, true);
  assert.equal(await db.clientLedgerBatch.count({ where: { engagementId } }), before);
  const reviewed = performance.now();
  const imported = await request('import', preview);
  const sealed = performance.now();
  assert.equal(imported.importState, 'SEALED');
  const retry = await request('import', preview);
  const retried = performance.now();
  const batchId = imported.importBatchId;
  assert.equal(retry.importBatchId, batchId);
  assert.equal(retry.sourceHash, imported.sourceHash);
  const batches = await db.clientLedgerBatch.findMany({ where: { engagementId, rawFileSha256: fileSha256 },
    select: { id: true, importState: true, normalizedDatasetDigest: true } });
  assert.deepEqual(batches, [{ id: batchId, importState: 'SEALED', normalizedDatasetDigest: imported.sourceHash }]);
  const totals = await db.clientLedgerLine.aggregate({ where: { batchId }, _count: true,
    _sum: { debit: true, credit: true, functionalAmount: true } });
  assert.deepEqual([totals._count, totals._sum.debit?.toFixed(6), totals._sum.credit?.toFixed(6),
    totals._sum.functionalAmount?.toFixed(6)], [5000, '4000.004000', '4000.004000', '0.000000']);
  assert.equal(await db.clientLedgerJournal.count({ where: { batchId } }), 1000);
  const proof = await db.clientLedgerRiskProvenance.findUniqueOrThrow({ where: { batchId } });
  assert.ok(Array.isArray(proof.manifest));
  const expected = new Map<string, string>();
  for (let j = 1; j <= 1000; j++) {
    expected.set(`C-${j}`, `LOAD-${j}`);
    for (let i = 1; i <= 4; i++) expected.set(`D-${j}-${i}`, `LOAD-${j}`);
  }
  for (const entry of proof.manifest) {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry));
    assert.equal(entry.isManual, true);
    assert.equal(entry.isYearEnd, false);
    assert.ok(typeof entry.stableLineId === 'string' && expected.has(entry.stableLineId));
    assert.equal(entry.stableJournalId, expected.get(entry.stableLineId));
    expected.delete(entry.stableLineId);
  }
  assert.equal(expected.size, 0);
  assert.equal(await db.auditEvent.count({ where: { engagementId, resourceId: batchId, action: 'CLIENT_LEDGER_SEALED' } }), 1);
  console.log('AC-48 interactive GL', JSON.stringify({ bytes: Buffer.byteLength(file), previewMs: Math.ceil(reviewed - start),
    importMs: Math.ceil(sealed - reviewed), retryMs: Math.ceil(retried - sealed) }));
}

export async function exerciseStagedLedgerLoad(engagementId: string, header: string, upload: Upload,
  review: (streamId: string) => Promise<Response>, publish: (streamId: string, revision: string) => Promise<Response>) {
  const { db } = await import('@auditsphere/server');
  const streamId = randomUUID();
  const started = performance.now();
  const hashes: string[] = [];
  let bytes = 0;
  for (let number = 0; number < 50; number++) {
    // Each ten parts use the entire 20-upload minute. Keep one listener and include waiting in elapsed time.
    if (number && number % 10 === 0) await delay(60500);
    const csv = ledgerCsv(header, 1000, 4, false, (number + 1) * 1000);
    bytes += Buffer.byteLength(csv);
    const preview = await upload('preview', csv);
    assert.equal(preview.status, 200, 'preview part ' + number);
    const { value } = await preview.json();
    assert.equal(value.fileSha256, createHash('sha256').update(csv).digest('hex'));
    const stage = await upload(`stage?streamId=${streamId}&partNumber=${number}&expectedParts=50&expectedJournals=50000&expectedLines=250000`, csv, value);
    assert.equal(stage.status, 200, 'stage part ' + number);
    const { value: receipt } = await stage.json();
    assert.equal(receipt.receivedParts, number + 1);
    hashes.push(number + ':' + receipt.chunkDigest);
  }
  const staged = performance.now();
  const response = await review(streamId);
  assert.equal(response.status, 200);
  const { value } = await response.json();
  assert.deepEqual([value.journals, value.lines, value.debit, value.credit, value.explicitRiskMetadata],
    [50000, 250000, '200000.200000', '200000.200000', true]);
  assert.equal(value.normalizedDatasetDigest, createHash('sha256').update('gl-import.stream.v2\n' + hashes.join('\n')).digest('hex'));
  const reviewed = performance.now();
  const publication = await publish(streamId, value.revision);
  assert.equal(publication.status, 200, await publication.clone().text());
  const { value: receipt } = await publication.json();
  const end = performance.now();
  assert.equal(receipt.sourceHash, value.normalizedDatasetDigest);
  const batchId = receipt.importBatchId;
  const proof = await db.clientLedgerRiskProvenance.findUniqueOrThrow({ where: { batchId } });
  assert.deepEqual([proof.parserVersion, proof.journalCount, proof.rowCount, proof.normalizedDatasetDigest, proof.reviewRevision],
    ['gl-stream-v2-attested', 50000, 250000, value.normalizedDatasetDigest, value.revision]);
  assert.match(JSON.stringify(proof.manifest), /^\[\{"flagRoot":"[a-f0-9]{64}"\}\]$/);
  const sealed = await db.clientLedgerLine.aggregate({ where: { batchId }, _count: true, _sum: { debit: true, credit: true, functionalAmount: true } });
  assert.deepEqual([sealed._count, sealed._sum.debit?.toFixed(6), sealed._sum.credit?.toFixed(6), sealed._sum.functionalAmount?.toFixed(6)],
    [250000, value.debit, value.credit, '0.000000']);
  assert.equal(await db.clientLedgerJournal.count({ where: { batchId } }), 50000);
  assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'CLIENT_LEDGER_SEALED', resourceId: batchId } }), 1);
  assert.deepEqual((await (await publish(streamId, value.revision)).json()).value, receipt);
  const { proofJournals } = await import('../../../packages/server/dist/modules/fieldwork/ledger-proof-worker.js');
  const journals = await db.$transaction(tx => proofJournals(tx, batchId), { timeout: 60000 });
  assert.ok(journals);
  assert.equal(journals.journalCount, 50000);
  assert.equal(journals.lineCount, 250000);
  assert.equal(journals.journalExceptionCount, 0);
  assert.equal(journals.movements.get('001')?.toFixed(), '200000.200000');
  assert.equal(journals.movements.get('003')?.toFixed(), '-200000.200000');
  const totals = await db.clientLedgerPart.aggregate({ where: { engagementId, streamId }, _count: true,
    _sum: { byteCount: true, journalCount: true, lineCount: true } });
  assert.deepEqual(totals, { _count: 50, _sum: { byteCount: bytes, journalCount: 50000, lineCount: 250000 } });
  assert.equal(await db.auditEvent.count({ where: { engagementId, action: 'CLIENT_LEDGER_PART_STAGED', resourceId: streamId } }), 50);
  assert.equal(await db.clientLedgerBatch.count({ where: { engagementId, stagedStreamId: streamId, importState: 'SEALED' } }), 1);
  console.log('AC-48 staged GL', JSON.stringify({ bytes, stagedMs: Math.ceil(staged - started),
    reviewMs: Math.ceil(reviewed - staged), publishMs: Math.ceil(end - reviewed), totalMs: Math.ceil(end - started), withinProposedBudget: end - started <= 300000 }));
}
