/** .NET string.Trim(): Unicode white space at both ends. */
const WS = '\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const EDGES = new RegExp(`^[${WS}]+|[${WS}]+$`, 'g');
export const netTrim = (value: string) => value.replace(EDGES, '');
