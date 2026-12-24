import { test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { inspectReadability, isReadablePdf, isReadableStoredPdf } from '../../../packages/server/src/platform/pdf-readability.js';
import { prerequisiteEvidence } from './question-evidence-fixture.js';
import { alteredDocument, docx, jpeg, png } from './question-file-fixture.js';

test('question evidence must decode and retain a complete image container', async () => {
  for (const [format, bytes] of [['jpeg', jpeg], ['png', png]] as const) {
    assert.equal(await inspectReadability(bytes, format), true);
    assert.equal(await inspectReadability(bytes, format === 'png' ? 'png-admission' : 'jpeg-admission'), true);
    assert.equal(await inspectReadability(bytes.subarray(0, -5), format), false);
    assert.equal(await inspectReadability(Buffer.concat([bytes.subarray(0, 10), bytes.subarray(-2)]), format), false);
    assert.equal(await inspectReadability(Buffer.concat([bytes, Buffer.from('trailing')]), format), false);
    assert.equal(await inspectReadability(bytes, format === 'png' ? 'jpeg' : 'png'), false);
  }
  const corrupt = Buffer.from(png);
  corrupt[29] ^= 1;
  assert.equal(await inspectReadability(corrupt, 'png'), false);
});

test('question evidence requires a WordprocessingML main document with no macro declarations or parts', async () => {
  assert.equal(await inspectReadability(docx, 'docx'), true);
  const broken = Buffer.from(docx);
  broken[34] ^= 1;
  for (const bytes of [broken, docx.subarray(0, -4), png, alteredDocument('word/vbaProject.bin', 'invalid'),
    alteredDocument('word/document.xml', '<document><body/></document>'),
    alteredDocument('word/document.xml', '<!DOCTYPE fake><fake/>'),
    alteredDocument('_rels/.rels', '<Relationships/>'),
    alteredDocument('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>')]) {
    assert.equal(await inspectReadability(bytes, 'docx'), false);
  }
});

test('new DOCX evidence rejects active content without changing retained readability', async () => {
  const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const relationshipType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const document = (content: string) =>
    alteredDocument('word/document.xml', `<w:document xmlns:w="${word}"><w:body><w:p>${content}</w:p></w:body></w:document>`);
  const relationshipPart = (content: string) =>
    alteredDocument('word/_rels/document.xml.rels', `<Relationships xmlns="${relationships}">${content}</Relationships>`);
  assert.equal(await inspectReadability(docx, 'docx-admission'), true);
  assert.equal(await inspectReadability(document('<w:fldSimple w:instr=" PAGE "/>'), 'docx-admission'), true);
  assert.equal(await inspectReadability(relationshipPart(
    `<Relationship Id="rId1" Type="${relationshipType}styles" Target="styles.xml"/>`), 'docx-admission'), true);
  const rejected = [
    relationshipPart(`<Relationship Id="rId1" Type="${relationshipType}hyperlink" Target="https://example.invalid/" TargetMode="External"/>`),
    relationshipPart(`<Relationship Id="rId1" Type="${relationshipType}package" Target="dummy.xml"/>`),
    alteredDocument('word/embeddings/dummy.xml', '<dummy/>'),
    document('<w:fldSimple w:instr="  includeText "/>'),
    document('<w:r><w:instrText> INCL</w:instrText></w:r><w:r><w:instrText>UDETEXT </w:instrText></w:r>'),
  ];
  for (const bytes of rejected) {
    assert.equal(await inspectReadability(bytes, 'docx'), true);
    assert.equal(await inspectReadability(bytes, 'docx-admission'), false);
  }
});

test('the image preview limit does not make a previously admitted 16 MP+ download unreadable', async () => {
  const chunk = (type: string, payload: Buffer) => {
    const output = Buffer.alloc(12 + payload.length);
    output.writeUInt32BE(payload.length, 0);
    output.write(type, 4, 'ascii');
    payload.copy(output, 8);
    output.writeUInt32BE(crc32(output.subarray(4, -4)), output.length - 4);
    return output;
  };
  const monoPng = (width: number) => {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(4000, 4);
    header[8] = 1; // one-bit grayscale
    const scanlines = Buffer.alloc(4000 * (1 + Math.ceil(width / 8)));
    return Buffer.concat([png.subarray(0, 8), chunk('IHDR', header), chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
  };
  const previous = monoPng(4001);
  assert.equal(await inspectReadability(monoPng(4000), 'png-admission'), true);
  assert.equal(await inspectReadability(previous, 'png-admission'), false);
  assert.equal(await inspectReadability(previous, 'png'), true);
});

test('a stored PDF that opened is loaded once, and only under its own checksum', async () => {
  const { content } = prerequisiteEvidence(randomUUID(), randomUUID(), randomUUID(), 'signed letter');
  const checksum = createHash('sha256').update(content).digest('hex');
  let loads = 0;
  const from = (bytes: Uint8Array) => async () => { loads++; return bytes; };
  assert.equal(await isReadableStoredPdf(checksum, from(content.subarray(0, -1))), false);
  assert.equal(await isReadableStoredPdf(checksum, from(content)), true);
  assert.equal(await isReadableStoredPdf(checksum, from(content)), true);
  assert.equal(await isReadablePdf(content), true);
  assert.equal(loads, 2);
  assert.equal(await isReadablePdf(content.subarray(0, 200)), false);
});
