function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function accountingBasis(source: unknown) {
  return record(source) && typeof source['basis'] === 'string' ? source['basis'] : null;
}

// ClientReportingPeriod identity and basis are immutable (202612180191).
// Older approvals pinned the period ID alone. Never infer from matching dates.
export function priorSourceForComparison(prior: unknown, current: unknown) {
  if (!record(prior) || Object.hasOwn(prior, 'basis') || !record(current) ||
      !prior['periodId'] || prior['periodId'] !== current['periodId']) return prior;
  const basis = accountingBasis(current);
  return basis ? { ...prior, basis } : prior;
}

// Historical plans have no engagement currency. Compare only what the prior
// approval recorded. Omit the second argument when hashing a new review.
export function planningScope(snapshot: Record<string, unknown>, approved: Record<string, unknown> = snapshot) {
  const keys = ['firmId', 'clientId', 'engagementId', 'serviceRoute', 'serviceProfileId', 'periodStart', 'periodEnd'];
  if (Object.hasOwn(approved, 'currency')) keys.push('currency');
  return keys.map(key => snapshot[key] ?? null);
}
