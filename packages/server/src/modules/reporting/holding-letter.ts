/** Stored notices cover a set of cases. Query order is not part of that set. */
export function coversOutstandingCases(recorded: unknown, current: readonly string[]): boolean {
  if (!Array.isArray(recorded) || recorded.length !== current.length) return false;
  const ids = new Set(recorded);
  return ids.size === current.length && current.every(id => ids.has(id));
}
