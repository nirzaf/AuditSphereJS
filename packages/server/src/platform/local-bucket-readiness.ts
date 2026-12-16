type BucketOperations = { head: () => Promise<unknown>; create: () => Promise<unknown> };
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const isNotFound = (error: unknown) =>
  typeof error === 'object' && error !== null && '$metadata' in error &&
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;
const isOwnedByUs = (error: unknown) =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === 'BucketAlreadyOwnedByYou';

/**
 * Serialize first-use HEAD/CREATE for this local bucket. Release the shared promise on success
 * or failure so later uploads can notice removed buckets and transient failures never poison retries.
 */
export function localBucketReadiness(ops: BucketOperations, pause = wait): () => Promise<void> {
  let pending: Promise<void> | undefined;
  async function provision() {
    try { await ops.head(); return; }
    catch (error) { if (!isNotFound(error)) throw error; }
    try { await ops.create(); }
    catch (error) {
      // Another process may have created the same bucket. Only exact verified ownership is recoverable.
      if (!isOwnedByUs(error)) throw error;
    }
    // A successful CREATE isn't enough: require the provider to report the bucket visible.
    for (const delay of [0, 50, 100, 200, 400]) {
      if (delay) await pause(delay);
      try { await ops.head(); return; }
      catch (error) { if (!isNotFound(error) || delay === 400) throw error; }
    }
  }
  return () => pending ??= provision().finally(() => { pending = undefined; });
}
