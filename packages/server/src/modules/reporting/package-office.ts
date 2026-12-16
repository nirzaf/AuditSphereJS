import { createHash } from 'node:crypto';
import { DOCX_CONTENT_TYPE, packageWordDocument, xmlText, zip } from '../../platform/docx.js';
import { PdfRenderError, renderTrustedPdf } from '../../platform/pdf-renderer.js';
import { normalizeStatementPdf } from './statement-pdf.js';
import { invalidPackage } from './package-request.js';

const workbookType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const packageFormats = {
  'financial-package-text.v1': { extension: 'txt', contentType: 'text/plain; charset=utf-8' },
  'financial-package-xlsx.v1': { extension: 'xlsx', contentType: workbookType },
  'financial-package-xlsx-controlled.v1': { extension: 'xlsx', contentType: workbookType },
  'financial-package-docx.v1': { extension: 'docx', contentType: DOCX_CONTENT_TYPE },
  'financial-package-pdf.v1': { extension: 'pdf', contentType: 'application/pdf' },
} as const;
export type PackageVersion = keyof typeof packageFormats;
export const isPackageVersion = (v: string): v is PackageVersion => Object.hasOwn(packageFormats, v);

function workbook(lines: string[], controlled: boolean) {
  if (lines.length > 1048576 || lines.some(line => line.length > 32767))
    throw invalidPackage('Canonical text exceeds spreadsheet limits.');
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relationships = (body: string) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + '</Relationships>';
  const link = (id: number, kind: string, target: string) =>
    '<Relationship Id="rId' + id + '" Type="' + rel + '/' + kind + '" Target="' + target + '"/>';
  const part = (name: string, xml: string) => ({ name, data: Buffer.from(xml) });
  const sheet = (rows: string) => '<worksheet xmlns="' + ns + '"><sheetData>' + rows + '</sheetData></worksheet>';
  // Inline strings only, including leading '=' and values resembling OOXML escape sequences.
  const cell = (row: number, value: string) => '<c r="A' + row + '" t="inlineStr"><is><t xml:space="preserve">' +
    xmlText(value.replace(/_x[0-9a-f]{4}_/gi, token => '_x005F_' + token.slice(1))) + '</t></is></c>';
  const names = controlled ? ['Financial package', 'Control'] : ['Financial package'];
  const override = (path: string, kind: string) => '<Override PartName="/xl/' + path +
    '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + kind + '+xml"/>';
  const parts = [
    part('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      override('workbook', 'sheet.main') + names.map((_, i) => override('worksheets/sheet' + (i + 1), 'worksheet')).join('') + '</Types>'),
    part('_rels/.rels', relationships(link(1, 'officeDocument', 'xl/workbook.xml'))),
    part('xl/_rels/workbook.xml.rels', relationships(names.map((_, i) => link(i + 2, 'worksheet', 'worksheets/sheet' + (i + 1) + '.xml')).join(''))),
    part('xl/workbook.xml', '<workbook xmlns="' + ns + '" xmlns:r="' + rel + '"><sheets>' +
      names.map((name, i) => '<sheet name="' + name + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 2) + '"/>').join('') +
      '</sheets>' + (controlled ? '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>' : '') + '</workbook>'),
    part('xl/worksheets/sheet1.xml', sheet(lines.map((line, i) => '<row r="' + (i + 1) + '">' + cell(i + 1, line) + '</row>').join(''))),
  ];
  if (controlled) parts.push(part('xl/worksheets/sheet2.xml', sheet('<row r="1">' + cell(1, 'Canonical line count') +
    "<c r=\"B1\"><f>COUNTA('Financial package'!A1:A" + lines.length + ')</f></c></row>')));
  return zip(parts);
}

async function pdf(lines: string[]) {
  const data: Record<string, string> = {};
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>AuditSphereOps controlled financial package export</title>
    <style>
    @page {size:A4;margin:18mm;
      @top-left {content:"AuditSphereOps — controlled financial package export";font:bold 10pt Arial,sans-serif}
      @bottom-center {content:"Page " counter(page) " of " counter(pages);font:8pt Arial,sans-serif}
    }
    body{margin:0;font:8pt/1.2 Arial,sans-serif;overflow-wrap:anywhere}
    p{white-space:pre-wrap;break-inside:avoid;margin:0}.heading{font-weight:bold}
    </style><body>` + lines.map((line, i) => {
    data['line' + i] = line.replaceAll('\t', '    ') || ' ';
    return (/^(===|---)/.test(line) ? '<p class="heading">' : '<p>') + '{{line' + i + '}}</p>';
  }).join('') + '</body></html>';
  const artifact = await renderTrustedPdf({ template: { id: 'financial-package-pdf', version: 1, html,
    sha256: createHash('sha256').update(html).digest('hex') }, data });
  if (artifact.blockedResourceCount) throw new PdfRenderError();
  return normalizeStatementPdf(artifact).bytes;
}

export async function packageExport(version: PackageVersion, text: string) {
  if (!text.trim()) throw invalidPackage('Missing package text.');
  if (version === 'financial-package-text.v1') return Buffer.from(text);
  // Bound paragraph and cell expansion before allocating line arrays or template placeholders.
  const maxLines = version === 'financial-package-pdf.v1' ? 10000 : 100000;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 && ++count > maxLines) throw invalidPackage('Package export exceeds the line limit.');
  }
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  if (version === 'financial-package-pdf.v1') return pdf(lines);
  if (version === 'financial-package-docx.v1') return packageWordDocument(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    lines.map(line => '<w:p><w:r><w:t xml:space="preserve">' + xmlText(line) + '</w:t></w:r></w:p>').join('') +
    '</w:body></w:document>');
  return workbook(lines, version === 'financial-package-xlsx-controlled.v1');
}
