import assert from 'node:assert/strict';

/** Only used by isolated, single-test processes. Keep unrelated diagnostics visible. */
export async function checkCompletionEvent<T>(stage: string | null, correlationId: string, action: () => Promise<T>) {
  const events: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[0].includes('audit.completion_failed')) events.push(JSON.parse(args[0]));
    else original(...args);
  };
  try {
    const result = await action();
    assert.deepEqual(events, stage ? [{ event: 'audit.completion_failed', owner: 'application-operations',
      stage, correlationId, runbook: 'docs/runbooks/queue-monitor.md#release-and-freeze-failures' }] : []);
    return result;
  } finally {
    console.error = original;
  }
}
