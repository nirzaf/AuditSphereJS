import { randomUUID } from 'node:crypto';

/** One approval of business settings that starts now, for tests that change a rule of the firm. */
export function settingRevision(firmId: string, category: string, version: number, approvedBy: string, overrides: Record<string, string> = {}, scopeKey = 'FIRM') {
  const at = new Date();
  return { id: randomUUID(), firmId, category, scopeKey, version, overrides, reason: 'Checked in a test', approvedBy, approvedAt: at, effectiveFrom: at };
}
