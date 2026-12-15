import { createHash } from 'node:crypto';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import { inspectWorkbookArchive, WorkbookArchiveRejectedError } from '../../platform/workbook-archive.js';
import { IntakeRefusal, parseIntakeCsv, splitIntake } from './period-intake.js';

type Events = {
  open?: (node: SaxesTagNS, parent?: string) => void;
  close?: (name: string) => void;
  text?: (name: string, value: string) => void;
};
type Formula = { periodCode: string; address: string; formula: string; cachedValue: string };
const reject = (reason: string): never => { throw new IntakeRefusal(reason); };
const unsafe = 'Macro-enabled and externally linked workbooks are rejected.';
const attr = (node: SaxesTagNS, key: string) => node.attributes[key]?.value ?? '';

/** Read literal XML values before any spreadsheet library converts a decimal to binary floating point. */
function xml(bytes: Buffer, events: Events) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  const text = (value: string) => events.text?.(stack.at(-1) ?? '', value);
  parser.on('doctype', () => reject('Workbook document type declarations are not supported.'));
  parser.on('opentag', tag => {
    if (stack.length >= 64) reject('Workbook XML nesting exceeds the intake limit.');
    events.open?.(tag, stack.at(-1));
    stack.push(tag.local);
  });
  parser.on('closetag', tag => {
    events.close?.(tag.local);
    stack.pop();
  });
  parser.on('text', text);
  parser.on('cdata', text);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let i = 0; i < bytes.length; i += 65536)
    parser.write(decoder.decode(bytes.subarray(i, i + 65536), { stream: true }));
  parser.write(decoder.decode()).close();
}

function parts(bytes: Buffer) {
  const files = new Map<string, Buffer>();
  inspectWorkbookArchive(bytes, (name, part) => {
    if (files.size >= 256) reject('Trial-balance workbook contains too many ZIP entries.');
    if (/\.xls[mx]$|\.xlam$|vbaProject|externalLinks/i.test(name)) reject(unsafe);
    files.set(name, part);
  });
  const read = (name: string) => files.get(name) ?? reject(`The workbook part '${name}' is missing.`);
  xml(read('[Content_Types].xml'), { open(tag) {
    if (/macro|externalLink/i.test(attr(tag, 'ContentType'))) reject(unsafe);
  } });
  const sheets: string[] = [];
  xml(read('xl/workbook.xml'), { open(tag) {
    if (tag.local === 'externalReferences' || tag.local === 'externalReference') reject(unsafe);
    if (tag.local === 'sheet') sheets.push(Object.values(tag.attributes).find(a => a.local === 'id' &&
      a.uri === 'http://schemas.openxmlformats.org/officeDocument/2006/relationships')?.value ?? '');
  } });
  if (sheets.length !== 1) reject('The XLSX profile requires exactly one worksheet per controlled import.');
  const targets = new Map<string, string>();
  for (const [name, part] of files) {
    if (!name.endsWith('.rels')) continue;
    xml(part, { open(tag) {
      if (tag.local !== 'Relationship') return;
      if (/^external$/i.test(attr(tag, 'TargetMode')) || /externalLink/i.test(attr(tag, 'Type'))) reject(unsafe);
      if (name !== 'xl/_rels/workbook.xml.rels') return;
      const id = attr(tag, 'Id');
      if (!id || targets.has(id)) reject('Invalid workbook relationship.');
      targets.set(id, attr(tag, 'Target'));
    } });
  }
  const target = targets.get(sheets[0])?.replace(/^\/?(?:xl\/)?/, '') ?? '';
  if (!/^worksheets\/[^/\\]+\.xml$/i.test(target)) reject('The worksheet relationship is missing.');
  const strings: string[] = [];
  const shared = files.get('xl/sharedStrings.xml');
  let current = '';
  if (shared) xml(shared, {
    open(tag) { if (tag.local === 'si') current = ''; },
    text(tag, value) {
      if (tag === 't') current += value;
      if (current.length > 32767) reject('Shared string exceeds the workbook cell limit.');
    },
    close(tag) {
      if (tag !== 'si') return;
      if (strings.length >= 1000000) reject('Too many shared strings.');
      strings.push(current);
    },
  });
  return { sheet: read('xl/' + target), strings };
}

function table(sheet: Buffer, strings: string[]) {
  const rows: string[][] = [];
  const formulas: Formula[] = [];
  let row: string[] | null = null;
  let rowNumber = 0;
  let formulaStart = 0;
  let periodColumn = -1;
  let cell: { address: string; column: number; type: string; value: string; formula: string | null; seenValue: boolean } | null = null;
  let size = 0;
  xml(sheet, {
    open(tag, parent) {
      if (tag.local === 'row') {
        const number = Number(attr(tag, 'r') || rowNumber + 1);
        if (row || parent !== 'sheetData' || !Number.isSafeInteger(number) || number <= rowNumber || number > 1048576)
          reject('Invalid or duplicate workbook row.');
        if (rows.length >= 480001) reject('Trial-balance intake exceeds the row limit.');
        rowNumber = number;
        formulaStart = formulas.length;
        row = [];
      }
      if (tag.local === 'c') {
        const address = attr(tag, 'r');
        const match = /^([A-P])([1-9]\d{0,6})$/.exec(address);
        if (!row || cell || parent !== 'row' || !match || Number(match[2]) !== rowNumber)
          return reject('Invalid cell address or more than 16 columns.');
        const column = match[1].charCodeAt(0) - 65;
        if (column in row) reject('Duplicate workbook cell.');
        cell = { address, column, type: attr(tag, 't'), value: '', formula: null, seenValue: false };
      }
      if (cell && tag.local === 'f') {
        if (parent !== 'c' || cell.formula !== null || (attr(tag, 't') && attr(tag, 't') !== 'normal'))
          reject('Shared, array or repeated workbook formulas are not supported.');
        cell.formula = '';
      }
      if (cell && tag.local === 'v') {
        if (parent !== 'c' || cell.seenValue) reject('Ambiguous workbook cell value.');
        cell.seenValue = true;
      }
    },
    text(tag, text) {
      if (!cell) return;
      if (tag === 'f' && cell.formula !== null) cell.formula += text;
      if ((tag === 'v' && cell.type !== 'inlineStr') || (tag === 't' && cell.type === 'inlineStr')) cell.value += text;
      if (cell.value.length > 32767 || (cell.formula?.length ?? 0) > 8192) reject('Workbook cell exceeds the intake limit.');
    },
    close(tag) {
      if (tag === 'c' && row && cell) {
        const { type, formula, address, column } = cell;
        let value = cell.value;
        if (formula !== null) {
          // D14: retain both the formula and the exact cached result. Never calculate a formula.
          if (!formula.trim() || !['', 'n'].includes(type) || !/^[+-]?\d+(?:\.\d+)?$/.test(value))
            reject(`Formula at source line ${rowNumber} has no usable cached value`);
          formulas.push({ periodCode: '', address, formula: '=' + formula, cachedValue: value });
        } else if (type === 's') {
          if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) reject('A shared string reference is invalid.');
          value = strings[Number(value)];
        } else if (!['', 'n', 'str', 'inlineStr'].includes(type)) reject(`Unsupported cell value at source line ${rowNumber}`);
        size += Buffer.byteLength(value);
        if (size > 64000000) reject('Expanded workbook values exceed the intake limit.');
        row[column] = value;
        cell = null;
      }
      if (tag === 'row' && row) {
        const values = Array.from(row, value => value ?? '');
        if (rows.length === 0) {
          if (formulas.length) reject('Workbook column names must be literal values.');
          periodColumn = values.findIndex(value => value.trim().toLowerCase() === 'periodcode');
        } else {
          const periodCode = values[periodColumn]?.trim().toUpperCase() ?? '';
          for (let i = formulaStart; i < formulas.length; i++) formulas[i].periodCode = periodCode;
        }
        rows.push(values);
        row = null;
      }
    },
  });
  if (rows.length < 2) reject('Trial-balance workbook has no data rows.');
  return { periods: splitIntake(rows[0], rows.slice(1)), formulas };
}

/** Worker-only entry. Source file identity stays distinct from each derived period CSV. */
export function parseIntakeFile(name: string, bytes: Buffer) {
  if (/\.csv$/i.test(name)) return { ...parseIntakeCsv(bytes), formulas: [] as Formula[] };
  if (!/\.xlsx$/i.test(name)) return reject('Choose a CSV or XLSX trial balance.');
  if (!bytes.length) return reject('Empty trial-balance workbook cannot be processed.');
  if (bytes.length > 25000000) return reject('Trial-balance workbook exceeds the 25 MB intake limit.');
  try {
    const { sheet, strings } = parts(bytes);
    return { fileSha256: createHash('sha256').update(bytes).digest('hex'), ...table(sheet, strings) };
  } catch (error) {
    if (error instanceof IntakeRefusal) throw error;
    if (error instanceof WorkbookArchiveRejectedError) return reject(error.message);
    return reject('The trial-balance workbook contains invalid XML.');
  }
}
