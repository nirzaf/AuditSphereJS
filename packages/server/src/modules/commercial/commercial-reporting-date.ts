/** Source DateOnly.TryParseExact("yyyy-MM-dd"): a real calendar day from year 0001 through 9999. */
export function commercialReportingDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return null;
  const at = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value ? null : at;
}
