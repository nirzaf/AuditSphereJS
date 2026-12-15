import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectReadability } from '../../../packages/server/src/platform/pdf-readability.js';
import { alteredDocument, docx, jpeg, png } from './question-file-fixture.js';

test('question evidence must decode and retain a complete image container', async () => {
  for (const [format, bytes] of [['jpeg', jpeg], ['png', png]] as const) {
    assert.equal(await inspectReadability(bytes, format), true);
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
