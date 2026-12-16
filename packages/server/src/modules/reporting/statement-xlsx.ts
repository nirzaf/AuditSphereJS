import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { xmlText, zip } from '../../platform/docx.js';
import { type Identity, longDate, verifiedDraft } from './statement-pdf.js';

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = (body: string) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + '</Relationships>';
const link = (id: string, kind: string, target: string) =>
  '<Relationship Id="' + id + '" Type="' + rel + '/' + kind + '" Target="' + target + '"/>';
const styles = '<styleSheet xmlns="' + ns + '">' +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0;(#,##0);&quot;–&quot;"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' + [0, 1, 2, 3].map(i => '<xf xfId="0" fillId="0" borderId="0" fontId="' + (i % 2) +
    '" numFmtId="' + (i >= 2 ? 164 : 0) + '"' + (i >= 2 ? ' applyNumberFormat="1"' : '') + (i % 2 ? ' applyFont="1"' : '') + '/>').join('') +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

// Only Decimal6 may produce numeric XML. Never pass amounts through binary floating point.
type Cell = string | { units: string };
const amount = (value: string | null): Cell => value === null ? 'Not available' : { units: Decimal6.fromInput(value).toFixed(0) };
const literal = (text: string) => xmlText(text.replace(/_x[0-9a-f]{4}_/gi, token => '_x005F_' + token.slice(1))).replaceAll('\r', '&#13;');

export function renderStatementXlsx(snapshot: Uint8Array, identity: Identity) {
  const { header, statements, notes, basis } = verifiedDraft(snapshot, identity);
  const parts: { name: string; data: Buffer }[] = [];
  const add = (name: string, xml: string) => parts.push({ name, data: Buffer.from(xml) });
  const names: string[] = [];
  let size = 0;
  function sheet(name: string) {
    if (!name || /[\\/?*\[\]:]/.test(name) || names.some(n => n.toLowerCase() === name.toLowerCase())) throw new Error('Invalid sheet name');
    const id = names.push(name);
    const rows: string[] = [];
    return {
      row(cells: Cell[], bold = false) {
        const n = rows.length + 1;
        const row = '<row r="' + n + '">' + cells.map((cell, i) => {
          const start = '<c r="' + String.fromCharCode(65 + i) + n + '" s="';
          if (typeof cell !== 'string') return start + (bold ? 3 : 2) + '"><v>' + cell.units + '</v></c>';
          return start + (bold && (n === 1 || i === 0) ? 1 : 0) + '" t="inlineStr"><is><t xml:space="preserve">' + literal(cell) + '</t></is></c>';
        }).join('') + '</row>';
        size += Buffer.byteLength(row);
        if (size > 32000000) throw new Error('Statement worksheet data exceeds limit');
        rows.push(row);
      },
      finish() { add('xl/worksheets/sheet' + id + '.xml', '<worksheet xmlns="' + ns + '"><sheetData>' + rows.join('') + '</sheetData></worksheet>'); },
    };
  }
  for (const statement of statements) {
    const tab = sheet(statement.title.slice(0, 31));
    const prefix = ['PROFIT_OR_LOSS', 'CASH_FLOWS', 'CHANGES_IN_EQUITY'].includes(statement.code) ? 'Year ended ' : 'As at ';
    tab.row(['', 'Note', prefix + longDate(header.currentPeriodEnd),
      header.priorPeriodEnd ? prefix + longDate(header.priorPeriodEnd) : 'Prior period not supplied'], true);
    for (const row of statement.rows) {
      if (row.depth > 100) throw new Error('Invalid statement depth');
      tab.row(['    '.repeat(row.depth) + row.label, row.noteReference ?? '',
        ...(row.kind === 'HEADING' ? [] : [amount(row.current), amount(row.prior)])], row.kind !== 'LINE');
    }
    tab.finish();
  }
  const schedule = sheet('Notes');
  schedule.row(['Note', 'Code', 'Record type', 'Period', 'Content state', 'Content or face destination', 'Face label',
    'Statement section', 'Currency', 'Display amount', 'Exact source amount', 'Preparer reference', 'Reference status'], true);
  if (!notes.length) schedule.row(['No package note disclosures or note schedules were supplied.']);
  for (const note of notes) {
    const key = [String(note.number), note.code];
    for (const [period, d] of [['Current', note.current], ['Comparative', note.comparative]] as const) {
      const text = d.state === 'PREPARER_MARKED_NOT_APPLICABLE_UNREVIEWED'
        ? d.rationale === null ? '' : 'Preparer rationale: ' + d.rationale : d.text ?? '';
      schedule.row([...key, 'DISCLOSURE', period, d.state, text, '', '', header.currency, '', '', '',
        'No external review or applicability decision is bound']);
    }
    for (const a of note.amounts) {
      for (const [period, value, ref] of [['Current', a.current, a.currentEvidenceReference],
        ['Comparative', a.comparative, a.comparativeEvidenceReference]] as const) {
        if (value !== null) schedule.row([...key, 'NOTE_SCHEDULE', period, 'PREPARER_SUPPLIED_UNREVIEWED',
          a.faceDestinationCode, a.label, a.statementSection, a.currency, amount(value), Decimal6.fromInput(value).toTrimmed(),
          ref ?? '', ref?.trim() ? 'Preparer reference; not independently verified' : 'No reference supplied']);
      }
    }
  }
  schedule.finish();
  const manifest = sheet('Basis');
  for (const line of basis) {
    manifest.row([line]);
    if (line.startsWith('Notes and disclosures:')) manifest.row(['Note schedules include statement section and current/comparative period amounts; Excel retains exact source amounts as text beside display-rounded numbers']);
  }
  manifest.finish();
  add('xl/styles.xml', styles);
  add('xl/workbook.xml', '<workbook xmlns="' + ns + '" xmlns:r="' + rel + '"><sheets>' +
    names.map((name, i) => '<sheet name="' + xmlText(name) + '" sheetId="' + (i + 1) + '" r:id="rIdSheet' + (i + 1) + '"/>').join('') + '</sheets></workbook>');
  add('xl/_rels/workbook.xml.rels', relationships(link('rIdStyles', 'styles', 'styles.xml') +
    names.map((_, i) => link('rIdSheet' + (i + 1), 'worksheet', 'worksheets/sheet' + (i + 1) + '.xml')).join('')));
  add('_rels/.rels', relationships(link('rId1', 'officeDocument', 'xl/workbook.xml')));
  const override = (path: string, kind: string) => '<Override PartName="/xl/' + path +
    '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.' + kind + '+xml"/>';
  add('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    override('workbook', 'sheet.main') + override('styles', 'styles') +
    names.map((_, i) => override('worksheets/sheet' + (i + 1), 'worksheet')).join('') + '</Types>');
  const bytes = zip(parts);
  if (bytes.length > 20000000) throw new Error('Statement workbook exceeds limit');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'),
    provenance: { renderer: 'auditspherejs.statement-xlsx.v1', snapshotHash: identity.snapshotHash, sheets: names.length } };
}
