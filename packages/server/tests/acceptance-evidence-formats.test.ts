import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'bun:test';
import { hasUnsafePdfContent } from '../src/platform/pdf-active-content.js';
import { isSafeWordBinary } from '../src/platform/word-binary.js';
import { compoundFile, wordStream } from './word-binary-fixture.js';

/** A minimal one-page PDF with optional extra catalog entries and extra objects. */
function pdf(catalogExtra = '', extraObjects: string[] = []) {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalogExtra}>>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
    ...extraObjects,
  ];
  let body = '%PDF-1.7\n';
  objects.forEach((object, index) => { body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  return Buffer.from(body + 'trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
}

function objectStreamPdf(compressed: string, filter = '/FlateDecode') {
  const data = filter === '/FlateDecode' ? deflateSync(Buffer.from(compressed, 'latin1')) : Buffer.from(compressed, 'latin1');
  const head = Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n4 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter ${filter} /Length ${data.length} >>\nstream\n`, 'latin1');
  return Buffer.concat([head, data, Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1')]);
}

describe('PDF admission screening (source AcceptanceEvidenceFile.UnsafePdfDictionary)', () => {
  it('admits ordinary page structure, strings and stream data that merely mention unsafe words', () => {
    expect(hasUnsafePdfContent(pdf())).toBe(false);
    expect(hasUnsafePdfContent(pdf('/Title (Notes on /JavaScript and /OpenAction) '))).toBe(false);
    const content = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Length 20 >>\nstream\n/JavaScript /JS /AA\nendstream\nendobj\n', 'latin1');
    expect(hasUnsafePdfContent(content)).toBe(false);
  });

  it.each([
    ['/OpenAction [3 0 R /Fit] '], ['/AcroForm << /Fields [] >> '], ['/Names << /EmbeddedFiles 9 0 R >> '],
    ['/Names << /JavaScript 9 0 R >> '], ['/AA << /O 9 0 R >> '], ['/Op#65nAction 9 0 R '],
  ])('refuses the catalog entry %s', entry => {
    expect(hasUnsafePdfContent(pdf(entry))).toBe(true);
  });

  it.each(['URI', 'GoToR', 'Launch', 'SubmitForm', 'ImportData', 'JavaScript'])('refuses a /S /%s action', action => {
    expect(hasUnsafePdfContent(pdf('', [`<< /Type /Action /S /${action} >>`]))).toBe(true);
  });

  it('keeps a named destination action and ordinary link targets', () => {
    expect(hasUnsafePdfContent(pdf('', ['<< /Type /Action /S /GoTo /D [3 0 R /Fit] >>']))).toBe(false);
  });

  it('scans dictionaries hidden in compressed object streams and refuses unscannable ones', () => {
    expect(hasUnsafePdfContent(objectStreamPdf('5 0 << /Type /Annot /Subtype /Link >>'))).toBe(false);
    expect(hasUnsafePdfContent(objectStreamPdf('5 0 << /S /JavaScript /JS (app.alert(1)) >>'))).toBe(true);
    expect(hasUnsafePdfContent(objectStreamPdf('5 0 << /Subtype /Link >>', '/LZWDecode'))).toBe(true);
  });

  it('fails closed on an unterminated string, a broken name escape or an unterminated stream', () => {
    expect(hasUnsafePdfContent(Buffer.from('%PDF-1.7\n1 0 obj\n<< /Title (open', 'latin1'))).toBe(true);
    expect(hasUnsafePdfContent(Buffer.from('%PDF-1.7\n1 0 obj\n<< /Bad#Z1 1 >>', 'latin1'))).toBe(true);
    expect(hasUnsafePdfContent(Buffer.from('%PDF-1.7\n1 0 obj\n<< /Length 4 >>\nstream\nabcd', 'latin1'))).toBe(true);
  });
});

describe('Legacy Word admission (source AcceptanceEvidenceFile ".doc")', () => {
  it('admits a Word document with its table stream and an empty object pool', () => {
    expect(isSafeWordBinary(compoundFile([
      { name: 'WordDocument', data: wordStream() }, { name: '0Table', data: Buffer.alloc(4096, 1) },
    ]))).toBe(true);
    expect(isSafeWordBinary(compoundFile([
      { name: 'WordDocument', data: wordStream(2) }, { name: '1Table', data: Buffer.alloc(4096, 1) },
      { name: 'ObjectPool', type: 1 },
    ]))).toBe(true);
  });

  it('refuses templates, macros, embedded objects, other storages and a missing table', () => {
    const table = { name: '0Table', data: Buffer.alloc(4096, 1) };
    expect(isSafeWordBinary(compoundFile([{ name: 'WordDocument', data: wordStream(1) }, table]))).toBe(false);
    expect(isSafeWordBinary(compoundFile([{ name: 'WordDocument', data: wordStream() }, table, { name: '_VBA_PROJECT', data: Buffer.alloc(4096) }]))).toBe(false);
    expect(isSafeWordBinary(compoundFile([{ name: 'WordDocument', data: wordStream() }, table, { name: 'ObjectPool', type: 1, child: 4 }]))).toBe(false);
    expect(isSafeWordBinary(compoundFile([{ name: 'WordDocument', data: wordStream() }, table, { name: 'Macros', type: 1 }]))).toBe(false);
    expect(isSafeWordBinary(compoundFile([{ name: 'WordDocument', data: wordStream(2) }, table]))).toBe(false);
    expect(isSafeWordBinary(compoundFile([{ name: 'WordDocument', data: Buffer.alloc(4096) }, table]))).toBe(false);
  });

  it('fails closed on a truncated container, a wrong signature or a cyclic chain', () => {
    const good = compoundFile([{ name: 'WordDocument', data: wordStream() }, { name: '0Table', data: Buffer.alloc(4096, 1) }]);
    expect(isSafeWordBinary(good.subarray(0, good.length - 600))).toBe(false);
    const signature = Buffer.from(good); signature[0] = 0;
    expect(isSafeWordBinary(signature)).toBe(false);
    const cyclic = Buffer.from(good); cyclic.writeUInt32LE(3, 512 + 3 * 4);
    expect(isSafeWordBinary(cyclic)).toBe(false);
    expect(isSafeWordBinary(Buffer.from('PK\x03\x04', 'latin1'))).toBe(false);
  });
});
