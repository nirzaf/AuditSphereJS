// Only local requests are persisted. A status or digest without independently
// verified file and permission receipts cannot establish a provider outcome.
export function localArchiveCopyStatus(copy: { operationStatus: string; operationResultDigest: string | null }) {
  if (copy.operationResultDigest !== null) return null;
  return copy.operationStatus === 'REQUESTED' || copy.operationStatus === 'BLOCKED_EXTERNAL' ? copy.operationStatus : null;
}
