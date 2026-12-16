import { expect, test } from 'bun:test';
import ExcelJS from 'exceljs';
import { packageExport, isPackageVersion } from '../src/modules/reporting/package-office.js';
import { unzip } from '../src/platform/docx.js';
import { UiError } from '../src/platform/ui-errors.js';

const lines = ['=== PACKAGE ===', '  نقد & <bank>  ', '=1+1', '+5', '-2', '@name', '0000123456789.000001', '', 'end', ''];
const text = lines.join('\r\n');

test('package workbook keeps source cells literal, counts the final blank and adds only the trusted formula', async () => {
  for (const controlled of [false, true]) {
    const format = controlled ? 'financial-package-xlsx-controlled.v1' : 'financial-package-xlsx.v1';
    const data = await packageExport(format, text);
    expect(data).toEqual(await packageExport(format, lines.join('\n')));
    const parts = unzip(data)!;
    expect([...parts.keys()].some(key => /vba|externalLink/i.test(key))).toBe(false);
    const main = parts.get('xl/worksheets/sheet1.xml')!.toString();
    expect(main.match(/<row r=/g)?.length).toBe(lines.length);
    expect(main).not.toContain('<f>');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(data).buffer);
    expect(book.worksheets.map(w => w.name)).toEqual(controlled ? ['Financial package', 'Control'] : ['Financial package']);
    for (const [i, line] of lines.entries()) expect(book.worksheets[0]!.getCell('A' + (i + 1)).text).toBe(line);
    if (controlled) {
      expect(book.worksheets[1]!.getCell('B1').formula).toBe("COUNTA('Financial package'!A1:A10)");
      expect(parts.get('xl/workbook.xml')!.toString()).toContain('</sheets><calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>');
    }
  }
});

test('package Word export preserves paragraphs, escapes markup and never adds executable parts', async () => {
  const data = await packageExport('financial-package-docx.v1', text);
  const parts = unzip(data)!;
  expect(parts.size).toBe(3);
  const doc = parts.get('word/document.xml')!.toString();
  expect(doc.match(/<w:p>/g)?.length).toBe(lines.length);
  expect(doc).toContain('xml:space="preserve">  نقد &amp; &lt;bank&gt;  </w:t>');
  expect(doc).not.toContain('<w:fld');
  expect(data).toEqual(await packageExport('financial-package-docx.v1', text));
});

test('package exports reject unknown versions, missing input and oversize workbook cells', async () => {
  expect(isPackageVersion('constructor')).toBe(false);
  expect(isPackageVersion('financial-package-xlsm.v1')).toBe(false);
  await expect(packageExport('financial-package-docx.v1', ' ')).rejects.toThrow(UiError);
  await expect(packageExport('financial-package-xlsx.v1', 'x'.repeat(32768))).rejects.toThrow(UiError);
  await expect(packageExport('financial-package-pdf.v1', 'a' + '\n'.repeat(10000))).rejects.toThrow(UiError);
});
