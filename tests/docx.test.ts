import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, inflateRawSync } from 'node:zlib';
import { readDocxCustomProperties, renderDocx, unzip as readZip, xmlText, zip } from '../packages/server/src/platform/docx.js';
import { jsonString } from '../packages/server/src/modules/commercial/commercial-documents-ui.js';
import {
  longDate, n2, optionalPlaces, renderCommercialDocx, signed,
} from '../packages/server/src/modules/commercial/commercial-document-renderer.js';

/** Reads a ZIP through its central directory, checking every entry's size and CRC. */
function unzip(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'end of central directory');
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(data.readUInt32LE(at), 0x02014b50);
    const method = data.readUInt16LE(at + 10), crc = data.readUInt32LE(at + 16), size = data.readUInt32LE(at + 20), length = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28), local = data.readUInt32LE(at + 42);
    const name = data.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    assert.equal(data.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const body = method === 8 ? inflateRawSync(data.subarray(start, start + size)) : data.subarray(start, start + size);
    assert.equal(body.length, length);
    assert.equal(crc32(body) >>> 0, crc);
    files.set(name, body);
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return files;
}
/** A strict enough well-formedness check: balanced elements, quoted attributes, and only the five predefined entities. */
const parse = (xml: string) => {
  const body = xml.replace(/^<\?xml [^?]*\?>/, '');
  const stack: string[] = [];
  for (const [, close, name, attributes, empty] of body.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g)) {
    assert.ok(!(close && (attributes || empty)), name);
    if (close) assert.equal(stack.pop(), name);
    else if (!empty) stack.push(name);
  }
  assert.deepEqual(stack, []);
  assert.equal(body.replace(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g, '').includes('<'), false, 'stray markup');
  assert.equal(/&(?!(?:amp|lt|gt|quot|apos);)/.test(body), false, 'bare ampersand');
};

test('a docx package has the content types, the package relationship and a well-formed main part', () => {
  const files = unzip(renderDocx([{ kind: 'paragraph', runs: [{ text: 'Hello <world> & "you"', bold: true, color: 'AB12CD', size: 24 }] }]));
  assert.deepEqual([...files.keys()], ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
  parse(files.get('[Content_Types].xml')!.toString('utf8'));
  assert.match(files.get('_rels/.rels')!.toString('utf8'), /Target="word\/document.xml"/);
  const document = files.get('word/document.xml')!.toString('utf8');
  parse(document);
  assert.match(document, /<w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"\/><w:b\/><w:color w:val="AB12CD"\/><w:sz w:val="24"\/><\/w:rPr>/);
  assert.match(document, /Hello &lt;world&gt; &amp; &quot;you&quot;/);
  assert.match(document, /<w:pgSz w:w="11906" w:h="16838"\/>/);
});

test('the package is deterministic and refuses unsafe colours and ragged tables', () => {
  const blocks = [{ kind: 'paragraph' as const, runs: [{ text: 'Same' }] }];
  assert.deepEqual(renderDocx(blocks), renderDocx(blocks));
  assert.throws(() => renderDocx([{ kind: 'paragraph', runs: [{ text: 'x', color: '"/><x' }] }]));
  assert.throws(() => renderDocx([{
    kind: 'table', header: ['A', 'B'], rows: [['1']], rightAligned: [], headerFill: '000000', cellSize: 19,
    borders: { top: { color: '000000', size: 4 }, bottom: { color: '000000', size: 4 }, insideHorizontal: { color: '000000', size: 4 } },
  }]));
  assert.equal(xmlText('a\u0001b\uD800c'), 'a�b�c');
  const stored = unzip(zip([{ name: 'a.txt', data: new Uint8Array(Buffer.from('abc')) }]));
  assert.equal(stored.get('a.txt')!.toString(), 'abc');
});

test('amounts and dates are formatted as the source formats them in the invariant culture', () => {
  assert.equal(n2('1234567.005'), '1,234,567.01');
  assert.equal(n2('0.004999'), '0.00');
  assert.equal(n2('-1234.5'), '-1,234.50');
  assert.equal(n2('999.995'), '1,000.00');
  assert.equal(optionalPlaces('10.500000', 2), '10.5');
  assert.equal(optionalPlaces('1.000000', 4), '1');
  assert.equal(optionalPlaces('12.345650', 4), '12.3457');
  assert.equal(signed('1781.250000'), '+1,781.25');
  assert.equal(signed('-1781.250000'), '−1,781.25');
  assert.equal(signed('0.000000'), '0.00');
  assert.equal(signed('0.001000'), '+0.00');
  assert.equal(longDate(new Date('2026-12-05T23:59:00Z')), '05 December 2026');
});

test('a branded commercial document carries the profile, the sections, the fee table and the closing text', () => {
  const bytes = renderCommercialDocx({
    profile: { legalName: 'Pat & Partners', address: 'West Bay, Doha', contactEmail: 'office@example.test', contactPhone: '', accentColorHex: '#1a2b3c', closingText: 'Thank you.\nKind regards' },
    title: 'Quotation', reference: 'ABCDEF12-R1', date: new Date('2026-12-15T10:00:00Z'), addressedTo: 'Gulf Trading WLL', signatureBlock: true,
    sections: [{ heading: 'Fee', paragraphs: ['Total'], table: { header: ['Role', 'Amount'], rows: [['Manager', '7,875.00']], rightAligned: [1] } }],
  });
  const xml = unzip(bytes).get('word/document.xml')!.toString('utf8');
  parse(xml);
  const text = [...xml.matchAll(/<w:t xml:space="preserve">([^<]*)<\/w:t>/g)].map(m => m[1]);
  assert.deepEqual(text, [
    'Pat &amp; Partners', 'West Bay, Doha', 'office@example.test', 'QUOTATION', 'Reference: ', 'ABCDEF12-R1', 'Date: ', '15 December 2026',
    'Prepared for: ', 'Gulf Trading WLL', 'Fee', 'Total', 'Role', 'Amount', 'Manager', '7,875.00', 'Thank you.', 'Kind regards', 'Acceptance',
    'For Pat &amp; Partners: ______________________________   Date: ______________',
    'For Gulf Trading WLL: ______________________________   Date: ______________',
  ]);
  assert.match(xml, /<w:shd w:val="clear" w:color="auto" w:fill="1A2B3C"\/>/);
  assert.match(xml, /<w:jc w:val="right"\/><\/w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"\/><w:sz w:val="19"\/><\/w:rPr><w:t xml:space="preserve">7,875.00/);
});

test('custom document properties round-trip, and anything else reads as unverifiable', () => {
  const property = { formatId: '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}', propertyId: 2, name: 'Input & <hash>', value: 'a'.repeat(64) };
  const bytes = renderDocx([{ kind: 'paragraph', runs: [{ text: 'x' }] }], [property]);
  const files = unzip(bytes);
  assert.deepEqual([...files.keys()], ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'docProps/custom.xml']);
  for (const xml of files.values()) parse(xml.toString('utf8'));
  assert.match(files.get('[Content_Types].xml')!.toString(), /PartName="\/docProps\/custom.xml" ContentType="application\/vnd.openxmlformats-officedocument.custom-properties\+xml"/);
  assert.deepEqual(readDocxCustomProperties(bytes), [property]);
  assert.deepEqual(readDocxCustomProperties(renderDocx([{ kind: 'paragraph', runs: [{ text: 'x' }] }])), []);
  assert.deepEqual([...readZip(bytes)!.keys()], [...files.keys()]);
  const corrupt = new Uint8Array(bytes);
  corrupt[Buffer.from(bytes).readUInt32LE(bytes.length - 6) - 3] ^= 0xff; // inside the last part's compressed data
  assert.equal(readDocxCustomProperties(corrupt), null);
  assert.equal(readDocxCustomProperties(new Uint8Array([1, 2, 3])), null);
  assert.throws(() => renderDocx([], [{ ...property, propertyId: 1 }]));
  assert.throws(() => renderDocx([], [{ ...property, formatId: 'nope' }]));
});

test('reviewed inputs serialize strings as System.Text.Json does by default', () => {
  assert.equal(jsonString('Plain text 123'), '"Plain text 123"');
  assert.equal(jsonString('a"b\\c/d'), '"a\\u0022b\\\\c/d"');
  assert.equal(jsonString("<&'+`>"), '"\\u003C\\u0026\\u0027\\u002B\\u0060\\u003E"');
  assert.equal(jsonString('\n\r\t\b\f\u0001'), '"\\n\\r\\t\\b\\f\\u0001"');
  assert.equal(jsonString('Café 😀'), '"Caf\\u00E9 \\uD83D\\uDE00"');
});
