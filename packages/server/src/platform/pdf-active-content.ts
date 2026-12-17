import { inflateSync } from 'node:zlib';

/**
 * Source AcceptanceEvidenceFile.UnsafePdfDictionary refuses any dictionary that carries one of these keys,
 * and any action whose /S type is one of the listed action names. This scan is applied to new admissions only.
 */
const unsafeKeys = new Set(['JavaScript', 'JS', 'OpenAction', 'AA', 'Launch', 'EmbeddedFiles', 'RichMedia', 'XFA',
  'SubmitForm', 'ImportData', 'AcroForm']);
const unsafeActions = new Set(['JavaScript', 'Launch', 'SubmitForm', 'ImportData', 'GoToR', 'URI']);
const MAX_INFLATED_BYTES = 64 * 1024 * 1024;
const MAX_OBJECT_STREAMS = 4096;

const whitespace = (b: number) => b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
const delimiter = (b: number) => b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d ||
  b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25;

class Unsafe extends Error {}

/** Decode a name token's #xx escapes. An invalid escape cannot hide a key and is refused. */
function decodeName(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    const b = bytes[i]!;
    if (b === 0x23) {
      const hex = String.fromCharCode(bytes[i + 1] ?? 0, bytes[i + 2] ?? 0);
      if (i + 2 >= end || !/^[0-9a-f]{2}$/i.test(hex)) throw new Unsafe();
      out += String.fromCharCode(parseInt(hex, 16));
      i += 2;
    } else out += String.fromCharCode(b);
  }
  return out;
}

/**
 * Scan object syntax for unsafe names. Strings, comments and ordinary stream data are skipped; object streams
 * are inflated and scanned because they carry compressed dictionaries.
 */
function scan(bytes: Uint8Array, objectStreams: Uint8Array[], nested: boolean) {
  let previous = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]!;
    if (b === 0x25) { // comment
      while (i < bytes.length && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i++;
      continue;
    }
    if (b === 0x28) { // literal string with balanced parentheses and escapes
      let depth = 1;
      i++;
      while (i < bytes.length && depth) {
        const c = bytes[i]!;
        if (c === 0x5c) i += 2;
        else { if (c === 0x28) depth++; else if (c === 0x29) depth--; i++; }
      }
      if (depth) throw new Unsafe();
      previous = '';
      continue;
    }
    if (b === 0x3c && bytes[i + 1] !== 0x3c) { // hex string
      while (i < bytes.length && bytes[i] !== 0x3e) i++;
      i++;
      previous = '';
      continue;
    }
    if (b === 0x3c) { i += 2; previous = ''; continue; }
    if (b === 0x2f) {
      let end = i + 1;
      while (end < bytes.length && !whitespace(bytes[end]!) && !delimiter(bytes[end]!)) end++;
      const name = decodeName(bytes, i + 1, end);
      if (unsafeKeys.has(name) || (previous === 'S' && unsafeActions.has(name))) throw new Unsafe();
      previous = name;
      i = end;
      continue;
    }
    if (!nested && b === 0x73 && i + 6 <= bytes.length && Buffer.from(bytes.subarray(i, i + 6)).toString('latin1') === 'stream' &&
        (i === 0 || whitespace(bytes[i - 1]!) || bytes[i - 1] === 0x3e)) {
      let start = i + 6;
      if (bytes[start] === 0x0d) start++;
      if (bytes[start] === 0x0a) start++;
      const end = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).indexOf('endstream', start, 'latin1');
      if (end < 0) throw new Unsafe();
      const window = Buffer.from(bytes.subarray(Math.max(0, i - 65_536), i)).toString('latin1');
      const headers = [...window.matchAll(/\d+\s+\d+\s+obj\b/g)];
      const dictionary = window.slice(headers.at(-1)?.index ?? 0);
      if (/\/Type\s*\/ObjStm\b/.test(dictionary)) {
        // Only Flate-compressed object streams can be scanned. Any other encoding could hide dictionaries.
        const filters = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dictionary)?.[1]?.match(/\/[A-Za-z0-9]+/g) ?? [];
        if (filters.length > 1 || (filters.length === 1 && filters[0] !== '/FlateDecode')) throw new Unsafe();
        if (objectStreams.length >= MAX_OBJECT_STREAMS) throw new Unsafe();
        objectStreams.push(bytes.subarray(start, end));
      }
      i = end + 9;
      previous = '';
      continue;
    }
    if (!whitespace(b)) previous = '';
    i++;
  }
}

/** True when a PDF's object syntax carries a source-refused key or action. Malformed syntax fails closed. */
export function hasUnsafePdfContent(bytes: Uint8Array): boolean {
  try {
    const objectStreams: Uint8Array[] = [];
    scan(bytes, objectStreams, false);
    let inflated = 0;
    for (const stream of objectStreams) {
      const body = new Uint8Array(inflateSync(stream, { maxOutputLength: MAX_INFLATED_BYTES }));
      inflated += body.length;
      if (inflated > MAX_INFLATED_BYTES) return true;
      scan(body, [], true);
    }
    return false;
  } catch {
    return true;
  }
}
