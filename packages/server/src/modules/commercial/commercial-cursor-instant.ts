/** Normalize the offset without losing the sub-millisecond part (PostgreSQL stores six fractional digits). */
export function cursorInstant(text: string): string | null {
  const at = new Date(text);
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1 || at.getUTCFullYear() > 9999) return null;
  const fraction = /:\d{2}:\d{2}\.(\d+)(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(text.trim())?.[1] ?? '';
  if (/[1-9]/.test(fraction.slice(6))) return null; // A nonzero finer instant cannot name a stored row.
  const extra = fraction.slice(3, 6).padEnd(3, '0');
  const utc = at.toISOString();
  return extra === '000' ? utc : utc.slice(0, -1) + extra + 'Z';
}

/** Keep the established millisecond display for values that need no more precision. */
export const displayCommercialInstant = (exactUtc: string) => exactUtc.replace(/(\.\d{3})000Z$/, '$1Z');
