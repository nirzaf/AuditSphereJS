/**
 * A conservative stand-in for .NET MailAddress.TryCreate as the source uses it to freeze a correspondence recipient:
 * either a bare address or "Display Name <address>", and the address alone is returned. The address needs exactly one
 * "@" with a non-empty local part and domain, no white space, no angle brackets, quotes, brackets, commas, semicolons
 * or colons, and no empty dot-separated label in the domain. Anything the source might accept beyond this (quoted
 * local parts, domain literals, comments) is refused, so a recipient is never frozen from an address the mail service
 * could misread.
 */
const ADDRESS = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+$/u;
const DISPLAY = /^(?:"[^"\\]*"|[^<>"]*?)\s*<([^<>]*)>$/u;

export function mailAddress(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  let value = text.trim();
  const display = DISPLAY.exec(value);
  if (display) value = display[1].trim();
  if (!ADDRESS.test(value)) return null;
  const [local, domain] = value.split('@');
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  if (domain.split('.').some(label => label === '' || label.startsWith('-') || label.endsWith('-'))) return null;
  return value;
}
