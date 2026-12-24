/** What a person reads when a change would touch a closed engagement file. */
export const CLOSED_FILE_MESSAGE = 'This engagement file is closed and read-only. Record a linked addendum instead.';

/**
 * PostgreSQL refuses every change to a closed engagement file with this state (migration 202612240001_closed_file_read_only).
 * A service that does not check first still gives the person an answer, not a server fault: both error filters ask here.
 */
export function isClosedFileRefusal(error: unknown): boolean {
  const { code, cause, meta } = (error ?? {}) as { code?: unknown; cause?: { originalCode?: unknown };
    meta?: { code?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } } };
  return [meta?.driverAdapterError?.cause?.originalCode, meta?.code, cause?.originalCode, code].includes('CF001');
}
