import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { unzip } from '../src/platform/docx.js';
import { textFromPdf } from './pdf-text.js';

export async function assertPositions(format: 'xlsx' | 'pdf' | 'docx', bytes: Buffer,
  positions: readonly (readonly [string, string, string, string])[]) {
  const labels = positions.map(([, label]) => label);
  if (format === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(new Uint8Array(bytes).buffer);
    const rows: ExcelJS.Row[] = [];
    workbook.worksheets[0].eachRow(row => {
      if (/^POSITION\d{3}$/.test(row.getCell(1).text)) rows.push(row);
    });
    assert.deepEqual(rows.map(row => row.getCell(1).text), labels);
    rows.forEach((row, i) => assert.equal(String(row.getCell(3).value), positions[i][3]));
  } else {
    const content = format === 'pdf' ? await textFromPdf(bytes) : unzip(bytes)?.get('word/document.xml')?.toString();
    assert.ok(content);
    assert.deepEqual(content.match(/POSITION\d{3}/g), labels);
  }
  console.log('AC-48 downloaded statement', { format, bytes: bytes.length, positions: labels.length });
}
