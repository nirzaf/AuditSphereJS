import { embedPdfSignature, type ReportSigningCredential } from './report-signing.js';

/**
 * Adds an invisible signature field to a finished PDF as an incremental update, ready for embedPdfSignature, as the
 * source's PDFsharp DigitalSignatureHandler does for the rendered report. The original bytes are kept unchanged at the
 * start of the file; the update appends a signature dictionary with a byte-range and contents placeholder, a locked
 * widget on the first page, an AcroForm, new revisions of the catalog and that page, and a cross-reference section that
 * points back to the original one. Only classic cross-reference tables are supported; a file that uses a
 * cross-reference stream, already has a form, or keeps its page annotations in a separate object is refused rather than
 * rewritten.
 */
export type PdfSignatureFieldOptions = {
  signingTime: Date;
  signerName: string;
  reason: string;
  location: string;
  /** Bytes reserved for the CMS container; the hex placeholder is twice this long. */
  contentsBytes?: number;
  /** The signature format named in the file; a personal signature is ETSI.CAdES.detached. */
  subFilter?: 'adbe.pkcs7.detached' | 'ETSI.CAdES.detached';
};

export class PdfSignatureFieldError extends Error {}

export const DEFAULT_SIGNATURE_CONTENTS_BYTES = 16_384;
const BYTE_RANGE_PLACEHOLDER = '/ByteRange [0 0 0 0]' + ' '.repeat(40);

/** Prepares the PDF and fills the placeholder with a detached CMS signature in one step. */
export function signPdf(pdf: Uint8Array, credential: ReportSigningCredential, options: PdfSignatureFieldOptions): Buffer {
  return embedPdfSignature(addPdfSignatureField(pdf, options), credential, options.signingTime);
}

export function addPdfSignatureField(pdf: Uint8Array, options: PdfSignatureFieldOptions): Buffer {
  const original = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  const text = original.toString('latin1');
  if (!text.startsWith('%PDF-')) throw new PdfSignatureFieldError('The file is not a PDF.');
  if (/\/ByteRange\s*\[/.test(text)) throw new PdfSignatureFieldError('The PDF already carries a signature dictionary.');

  const startXref = lastStartXref(text);
  const { offsets, trailer } = readCrossReferences(text, startXref);
  const size = integerEntry(trailer, 'Size');
  const root = referenceEntry(trailer, 'Root');
  if (size === null || root === null) throw new PdfSignatureFieldError('The PDF trailer has no size or document catalog.');

  const object = (ref: Reference) => readObjectDictionary(text, offsets, ref);
  const catalog = object(root);
  if (/\/AcroForm\b/.test(catalog)) throw new PdfSignatureFieldError('The PDF already has a form; it is not signed here.');
  const firstPage = firstPageReference(object, catalog);
  const page = object(firstPage);

  const [signature, widget, form] = [size, size + 1, size + 2];
  const annotations = /\/Annots\s*(\[|\d+\s+\d+\s+R)/.exec(page);
  if (annotations && annotations[1] !== '[') throw new PdfSignatureFieldError('The first page keeps its annotations in a separate object; it is not signed here.');
  const pageRevision = annotations
    ? page.slice(0, annotations.index + annotations[0].length) + `${widget} 0 R ` + page.slice(annotations.index + annotations[0].length)
    : insertBeforeClose(page, `/Annots [${widget} 0 R]`);

  const contentsBytes = options.contentsBytes ?? DEFAULT_SIGNATURE_CONTENTS_BYTES;
  if (!Number.isInteger(contentsBytes) || contentsBytes < 1024) throw new PdfSignatureFieldError('The signature contents placeholder is too small.');
  const objects: Array<[number, number, string]> = [
    [root.number, root.generation, insertBeforeClose(catalog, `/AcroForm ${form} 0 R`)],
    [firstPage.number, firstPage.generation, pageRevision],
    [signature, 0, `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /${options.subFilter ?? 'adbe.pkcs7.detached'} ${BYTE_RANGE_PLACEHOLDER}/Contents <${'0'.repeat(contentsBytes * 2)}> `
      + `/M ${pdfDate(options.signingTime)} /Name ${pdfText(options.signerName)} /Reason ${pdfText(options.reason)} /Location ${pdfText(options.location)} >>`],
    [widget, 0, `<< /Type /Annot /Subtype /Widget /FT /Sig /T ${pdfText('Signature1')} /Rect [0 0 0 0] /F 132 /V ${signature} 0 R /P ${firstPage.number} ${firstPage.generation} R >>`],
    [form, 0, `<< /Fields [${widget} 0 R] /SigFlags 3 >>`],
  ];

  let update = text.endsWith('\n') || text.endsWith('\r') ? '' : '\n';
  const written: Array<[number, number, number]> = [];
  for (const [number, generation, body] of objects) {
    written.push([number, generation, original.length + update.length]);
    update += `${number} ${generation} obj\n${body}\nendobj\n`;
  }
  const xrefAt = original.length + update.length;
  update += 'xref\n';
  for (const [number, generation, offset] of written.sort((a, b) => a[0] - b[0]))
    update += `${number} 1\n${String(offset).padStart(10, '0')} ${String(generation).padStart(5, '0')} n\r\n`;
  const carried = ['Info', 'ID'].map((key) => rawEntry(trailer, key)).filter((entry): entry is string => entry !== null).join(' ');
  update += `trailer\n<< /Size ${size + 3} /Root ${root.number} ${root.generation} R /Prev ${startXref}${carried ? ' ' + carried : ''} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.concat([original, Buffer.from(update, 'latin1')]);
}

type Reference = { number: number; generation: number };

export function lastStartXref(text: string): number {
  const match = /startxref\s+(\d{1,12})\s+%%EOF\s*$/.exec(text.slice(-1024));
  if (!match) throw new PdfSignatureFieldError('The PDF has no cross-reference position at its end.');
  return Number(match[1]);
}

/** Reads every classic cross-reference section from the newest back through /Prev; the newest entry for an object wins. */
export function readCrossReferences(text: string, start: number) {
  const offsets = new Map<number, { offset: number; generation: number }>();
  let trailer: string | null = null;
  const seen = new Set<number>();
  for (let at: number | null = start; at !== null;) {
    if (seen.has(at) || seen.size > 64) throw new PdfSignatureFieldError('The PDF cross-reference chain loops.');
    seen.add(at);
    if (text.slice(at, at + 4) !== 'xref') throw new PdfSignatureFieldError('The PDF uses a cross-reference stream; it is not signed here.');
    let cursor = at + 4;
    const subsection = /\s*(\d+)\s+(\d+)[ \t]*\r?\n?/y;
    for (;;) {
      subsection.lastIndex = cursor;
      const header = subsection.exec(text);
      if (!header) break;
      const [first, count] = [Number(header[1]), Number(header[2])];
      cursor = subsection.lastIndex;
      for (let i = 0; i < count; i++) {
        const entry = /\s*(\d{10}) (\d{5}) ([nf])/y;
        entry.lastIndex = cursor;
        const row = entry.exec(text);
        if (!row) throw new PdfSignatureFieldError('The PDF cross-reference table is malformed.');
        cursor = entry.lastIndex;
        if (row[3] === 'n' && !offsets.has(first + i)) offsets.set(first + i, { offset: Number(row[1]), generation: Number(row[2]) });
        else if (row[3] === 'f' && !offsets.has(first + i)) offsets.set(first + i, { offset: -1, generation: Number(row[2]) });
      }
    }
    const trailerAt = text.indexOf('trailer', cursor);
    if (trailerAt < 0 || text.slice(cursor, trailerAt).trim() !== '') throw new PdfSignatureFieldError('The PDF cross-reference table has no trailer.');
    const dictionary = balancedDictionary(text, text.indexOf('<<', trailerAt));
    trailer ??= dictionary;
    if (/\/XRefStm\b/.test(dictionary)) throw new PdfSignatureFieldError('The PDF uses a cross-reference stream; it is not signed here.');
    const previous = integerEntry(dictionary, 'Prev');
    at = previous;
  }
  return { offsets, trailer: trailer! };
}

export function readObjectDictionary(text: string, offsets: Map<number, { offset: number; generation: number }>, ref: Reference): string {
  const entry = offsets.get(ref.number);
  if (!entry || entry.offset < 0 || entry.generation !== ref.generation) throw new PdfSignatureFieldError(`The PDF object ${ref.number} is missing.`);
  const header = /(\d+)\s+(\d+)\s+obj\s*/y;
  header.lastIndex = entry.offset;
  const match = header.exec(text);
  if (!match || Number(match[1]) !== ref.number || Number(match[2]) !== ref.generation) throw new PdfSignatureFieldError(`The PDF object ${ref.number} is not where the cross-reference table says.`);
  if (text.slice(header.lastIndex, header.lastIndex + 2) !== '<<') throw new PdfSignatureFieldError(`The PDF object ${ref.number} is not a dictionary.`);
  return balancedDictionary(text, header.lastIndex);
}

function firstPageReference(object: (ref: Reference) => string, catalog: string): Reference {
  let ref = referenceEntry(catalog, 'Pages');
  for (let depth = 0; ref !== null && depth < 32; depth++) {
    const node = object(ref);
    if (/\/Type\s*\/Page(?![s\w])/.test(node)) return ref;
    const kids = /\/Kids\s*\[\s*(\d+)\s+(\d+)\s+R/.exec(node);
    if (!kids) throw new PdfSignatureFieldError('The PDF page tree has no pages.');
    ref = { number: Number(kids[1]), generation: Number(kids[2]) };
  }
  throw new PdfSignatureFieldError('The PDF page tree has no pages.');
}

/** The dictionary that opens at `start`, skipping literal strings, hex strings and comments inside it. */
function balancedDictionary(text: string, start: number): string {
  if (start < 0 || text.slice(start, start + 2) !== '<<') throw new PdfSignatureFieldError('The PDF dictionary is malformed.');
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '<' && text[i + 1] === '<') { depth++; i++; }
    else if (c === '>' && text[i + 1] === '>') { depth--; i++; if (depth === 0) return text.slice(start, i + 1); }
    else if (c === '<') { const end = text.indexOf('>', i); if (end < 0) break; i = end; }
    else if (c === '(') {
      let nesting = 1;
      for (i++; i < text.length && nesting > 0; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '(') nesting++;
        else if (text[i] === ')') nesting--;
      }
      i--;
    } else if (c === '%') { while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; }
  }
  throw new PdfSignatureFieldError('The PDF dictionary is malformed.');
}

const insertBeforeClose = (dictionary: string, entry: string) => `${dictionary.slice(0, -2).trimEnd()} ${entry} >>`;

/** The value of a top-level key of a dictionary; only the outermost level is searched. */
function rawEntry(dictionary: string, key: string): string | null {
  const body = dictionary.slice(2, -2);
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '<' && body[i + 1] === '<') { depth++; i++; continue; }
    if (c === '>' && body[i + 1] === '>') { depth--; i++; continue; }
    if (c === '(') { let n = 1; for (i++; i < body.length && n > 0; i++) { if (body[i] === '\\') i++; else if (body[i] === '(') n++; else if (body[i] === ')') n--; } i--; continue; }
    if (depth !== 0 || c !== '/' || body.slice(i + 1, i + 1 + key.length) !== key || /[\w.#-]/.test(body[i + 1 + key.length] ?? '')) continue;
    const rest = body.slice(i + 1 + key.length);
    const value = /^\s*(\d+\s+\d+\s+R|\d+|\[[^\]]*\]|\/[^\s/<>[\]()]+)/.exec(rest);
    return value ? `/${key} ${value[1]!.trim()}` : null;
  }
  return null;
}

export function integerEntry(dictionary: string, key: string): number | null {
  const raw = rawEntry(dictionary, key);
  const match = raw && /^\/\w+ (\d+)$/.exec(raw);
  return match ? Number(match[1]) : null;
}

export function referenceEntry(dictionary: string, key: string): Reference | null {
  const raw = rawEntry(dictionary, key);
  const match = raw && /^\/\w+ (\d+)\s+(\d+)\s+R$/.exec(raw);
  return match ? { number: Number(match[1]), generation: Number(match[2]) } : null;
}

/** A PDF text string as UTF-16BE hex, so any name or reason is carried exactly without escaping rules. */
function pdfText(value: string): string {
  const bytes = [0xfe, 0xff];
  for (let i = 0; i < value.length; i++) { const code = value.charCodeAt(i); bytes.push(code >> 8, code & 0xff); }
  return `<${Buffer.from(bytes).toString('hex').toUpperCase()}>`;
}

function pdfDate(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `(D:${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z)`;
}
