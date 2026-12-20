function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only for comparison against a live, revalidated letter. Each acceptance can
// have just one immutable verification. Never backfill stored approval evidence.
export function priorLetterForComparison(prior: unknown, current: unknown, approvedAt: Date) {
  if (!record(prior) || Object.hasOwn(prior, 'signedPdf') || !record(current)
    || !prior['acceptanceId'] || prior['acceptanceId'] !== current['acceptanceId']) return prior;
  const proof = current['signedPdf'];
  if (!record(proof) || typeof proof['verifiedAt'] !== 'string'
    || !(Date.parse(proof['verifiedAt']) <= approvedAt.getTime())) return prior;
  // Leave every other field in the historical reference subject to the terms digest.
  return { ...prior, signedPdf: proof };
}
