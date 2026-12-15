import { createHash } from 'node:crypto';

/** System.Text.Json's default encoder: ASCII only, with HTML-sensitive characters escaped. */
export function jsonText(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (code < 0x20 || code > 0x7e || '"&\'+<>`'.includes(ch)) {
      for (let i = 0; i < ch.length; i++) out += '\\u' + ch.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
    } else out += ch;
  }
  return out + '"';
}

/** Ordered source projections containing strings, nulls, booleans and safe integer revisions. */
export function dotnetJsonHash(value: unknown) {
  const json = JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/g, token => jsonText(JSON.parse(token)));
  return createHash('sha256').update(json).digest('hex');
}
