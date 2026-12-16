import { createHash } from 'node:crypto';
import { Decimal6 } from '../../platform/decimal6.js';
import { jsonText } from '../../platform/dotnet-json.js';

// System.Text.Json emits numeric(19,6) values as unquoted decimals and writes a UTC
// DateTimeOffset with a literal +00:00. Neither is a JavaScript floating-point value.
type Value = string | boolean | number | bigint | Decimal6 | Date | null | Value[] | { [key: string]: Value };
function encode(value: Value): string {
  if (value instanceof Decimal6) return value.toFixed();
  if (value instanceof Date) return JSON.stringify(value.toISOString().replace(/0+Z$/, 'Z').replace(/\.?Z$/, '+00:00'));
  if (typeof value === 'string') return jsonText(value);
  if (value === null || typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']';
  return '{' + Object.entries(value).map(([key, item]) => jsonText(key) + ':' + encode(item)).join(',') + '}';
}
export const statementHash = (value: Value) => createHash('sha256').update(encode(value)).digest('hex');
export const ordinal = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
