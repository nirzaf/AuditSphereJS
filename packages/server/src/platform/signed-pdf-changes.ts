import { PdfSignatureFieldError, integerEntry, lastStartXref, readCrossReferences, readObjectDictionary, referenceEntry } from './pdf-signature-field.js';

/**
 * Proves that a returned PDF is the file that was handed out plus one signature field, and nothing else (docs/parity
 * D-P77). The handed-out bytes must stand unchanged at the start. The part after them may only add a signature field to a
 * page and to the catalog. Any other new version of an existing object would change what a reader shows, so it is refused.
 */
export class SignedPdfChangeError extends Error {}
export type PageBox = { page: number; left: number; bottom: number; right: number; top: number };

class Reference { constructor(readonly number: number, readonly generation: number) {} }
type Value = string | Reference | Value[] | { [key: string]: Value };
const refuse = (what: string): never => { throw new SignedPdfChangeError(what); };
const CHANGED = 'The signed file changes more than the signature. Sign the downloaded copy without editing it.';
const NOT_THE_COPY = 'The signed file is not the downloaded copy with a signature added. Download the report again and sign that file.';

const DELIMITER = /[\s()<>[\]{}/%]/;
/** Reads one PDF value in a form in which spacing, key order and number notation make no difference. */
function readValue(text: string, start: number): { value: Value; end: number } {
  let i = skip(text, start);
  const c = text[i];
  if (text.startsWith('<<', i)) {
    const entries: Record<string, Value> = {};
    for (i = skip(text, i + 2); !text.startsWith('>>', i); i = skip(text, i)) {
      if (text[i] !== '/') return refuse(CHANGED);
      const key = readValue(text, i), entry = readValue(text, key.end), name = key.value as string;
      if (Object.hasOwn(entries, name)) return refuse(CHANGED);
      entries[name] = entry.value;
      i = entry.end;
    }
    return { value: Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1))), end: i + 2 };
  }
  if (c === '[') {
    const items: Value[] = [];
    for (i = skip(text, i + 1); text[i] !== ']'; i = skip(text, i)) { const item = readValue(text, i); items.push(item.value); i = item.end; }
    return { value: items, end: i + 1 };
  }
  if (c === '(') {
    let depth = 0, end = i;
    do {
      if (end >= text.length) return refuse(CHANGED);
      if (text[end] === '\\') end++; else if (text[end] === '(') depth++; else if (text[end] === ')') depth--;
      end++;
    } while (depth > 0);
    return { value: text.slice(i, end), end };
  }
  if (c === '<') { const end = text.indexOf('>', i); return end < 0 ? refuse(CHANGED) : { value: text.slice(i, end + 1).replace(/\s/g, '').toLowerCase(), end: end + 1 }; }
  const reference = /(\d+)\s+(\d+)\s+R(?![^\s()<>[\]{}/%])/y;
  reference.lastIndex = i;
  const match = reference.exec(text);
  if (match) return { value: new Reference(Number(match[1]), Number(match[2])), end: reference.lastIndex };
  let end = c === '/' ? i + 1 : i;
  while (end < text.length && !DELIMITER.test(text[end]!)) end++;
  const token = text.slice(i, end);
  if (token === '' || (c === '/' && token.includes('#'))) return refuse(CHANGED);
  return { value: /^[+-]?(\d+\.?\d*|\.\d+)$/.test(token) ? String(Number(token)) : token, end };
}
function skip(text: string, i: number): number {
  for (;;) {
    while (i < text.length && /[\s\0]/.test(text[i]!)) i++;
    if (i >= text.length) return refuse(CHANGED);
    if (text[i] !== '%') return i;
    while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++;
  }
}
type Dictionary = { [key: string]: Value };
const isDictionary = (value: Value | undefined): value is Dictionary => typeof value === 'object' && !Array.isArray(value) && !(value instanceof Reference);
const same = (a: Value | undefined, b: Value | undefined) => JSON.stringify(a) === JSON.stringify(b);

/** The catalog keys that signing tools add. None of them runs or shows anything. */
const CATALOG_ADDITIONS = new Set(['/AcroForm', '/Extensions', '/Metadata', '/Version', '/Perms']);
const FORM_KEYS = new Set(['/Fields', '/SigFlags', '/DR', '/DA', '/Q']);
const FIELD_KEYS = new Set(['/Type', '/Subtype', '/FT', '/T', '/TU', '/Rect', '/F', '/Ff', '/V', '/P', '/AP', '/MK', '/BS', '/Border', '/DR', '/DA', '/Q', '/M', '/NM', '/Lock', '/SV', '/AS']);

/** Throws SignedPdfChangeError with a text for the Partner unless `signed` is `prepared` plus one signature field. */
export function requireOnlySignatureAdded(prepared: Uint8Array, signed: Uint8Array, occupied: readonly PageBox[]): void {
  const before = Buffer.from(prepared.buffer, prepared.byteOffset, prepared.byteLength), after = Buffer.from(signed.buffer, signed.byteOffset, signed.byteLength);
  if (after.length <= before.length || !after.subarray(0, before.length).equals(before)) refuse(NOT_THE_COPY);
  const old = before.toString('latin1'), text = after.toString('latin1');
  try {
    const original = readCrossReferences(old, lastStartXref(old)), current = readCrossReferences(text, lastStartXref(text));
    const size = integerEntry(original.trailer, 'Size')!, root = referenceEntry(original.trailer, 'Root')!, info = referenceEntry(original.trailer, 'Info');
    if (referenceEntry(current.trailer, 'Root')?.number !== root.number) refuse(CHANGED);
    const object = (offsets: typeof current.offsets, source: string, number: number, generation = offsets.get(number)?.generation ?? 0) =>
      readValue(readObjectDictionary(source, offsets, { number, generation }), 0).value as Dictionary;
    const oldCatalog = object(original.offsets, old, root.number), pages = object(original.offsets, old, (oldCatalog['/Pages'] as Reference).number);
    const pageNumbers = (pages['/Kids'] as Reference[]).map(kid => kid.number);
    for (const [number, entry] of original.offsets) {
      const now = current.offsets.get(number);
      if (number === 0 || number === root.number || number === info?.number || pageNumbers.includes(number)) continue;
      if (!now || now.offset !== entry.offset || now.generation !== entry.generation) refuse(CHANGED);
    }
    for (const [number, entry] of current.offsets) if (number >= size && entry.offset >= 0 && entry.offset < before.length) refuse(CHANGED);

    const catalog = object(current.offsets, text, root.number);
    for (const key of Object.keys(catalog)) if (!CATALOG_ADDITIONS.has(key) && !same(catalog[key], oldCatalog[key])) refuse(CHANGED);
    if (Object.keys(oldCatalog).some(key => !(key in catalog))) refuse(CHANGED);
    const resolve = (value: Value | undefined): Value | undefined => value instanceof Reference ? object(current.offsets, text, value.number, value.generation) : value;
    const form = resolve(catalog['/AcroForm']);
    if (!isDictionary(form) || Object.keys(form).some(key => !FORM_KEYS.has(key))) return refuse(CHANGED);
    const fields = Array.isArray(form['/Fields']) ? form['/Fields'] : [];
    if (fields.length !== 1) refuse('The signed file must hold exactly one signature. Sign the downloaded copy once.');

    let widgets = 0;
    pageNumbers.forEach((number, index) => {
      const was = object(original.offsets, old, number), now = object(current.offsets, text, number);
      for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) if (key !== '/Annots' && !same(was[key], now[key])) refuse(CHANGED);
      let annotations = now['/Annots'];
      if (annotations && !Array.isArray(annotations)) {
        // Some tools keep the list in an object of its own.
        const at = current.offsets.get(annotations instanceof Reference ? annotations.number : -1);
        const header = /\d+\s+\d+\s+obj/y;
        header.lastIndex = at?.offset ?? 0;
        if (!at || !header.exec(text)) return refuse(CHANGED);
        annotations = readValue(text, header.lastIndex).value;
      }
      for (const annotation of (annotations ?? []) as Value[]) {
        if (++widgets > 1 || !same(annotation, fields[0])) refuse(CHANGED);
        const field = resolve(annotation);
        if (!isDictionary(field) || field['/Subtype'] !== '/Widget' || field['/FT'] !== '/Sig' || Object.keys(field).some(key => !FIELD_KEYS.has(key))) return refuse(CHANGED);
        const box = (Array.isArray(field['/Rect']) ? field['/Rect'] : []).map(Number);
        if (box.length !== 4 || !box.every(Number.isFinite)) return refuse(CHANGED);
        const [left, right] = [Math.min(box[0]!, box[2]!), Math.max(box[0]!, box[2]!)], [bottom, top] = [Math.min(box[1]!, box[3]!), Math.max(box[1]!, box[3]!)];
        if (right > left && top > bottom && occupied.some(o => o.page === index + 1 && left < o.right && right > o.left && bottom < o.top && top > o.bottom))
          refuse('The visible signature covers part of the report. Place it on an empty part of the page, or make it invisible.');
      }
    });
    if (widgets !== 1) refuse(CHANGED);
  } catch (error) {
    if (error instanceof PdfSignatureFieldError || error instanceof RangeError || error instanceof TypeError) refuse(CHANGED);
    throw error;
  }
}
