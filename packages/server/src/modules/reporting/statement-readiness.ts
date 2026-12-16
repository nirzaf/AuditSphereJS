import { z } from 'zod';
import { invalidPackage } from './package-request.js';

export const reviewedChecks = ['NOTE_CONTENT', 'EQUITY_SOURCE_LINEAGE'] as const;
const state = z.object({
  status: z.literal('UNAPPROVED_DRAFT'), canPin: z.literal(false),
  checks: z.array(z.object({ code: z.string().min(1), passed: z.boolean(), detail: z.string() })).min(1).max(50),
  warnings: z.array(z.object({ code: z.string().min(1), detail: z.string() })).max(200),
});
type Decision = { id: string; pinId: string; snapshotHash: string; decision: string; actorId: string };
type Draft = { id: string; snapshotHash: string; actorId: string };

// Evaluate content only. Source freshness, authority and the saved PDF are separate promotion gates.
export function candidateContent(draft: Draft, snapshot: unknown, latest: Decision | null) {
  const parsed = state.safeParse(snapshot);
  if (!parsed.success) throw invalidPackage('The draft snapshot has no verifiable presentation checks.');
  const approval = latest?.decision === 'APPROVED' && latest.pinId === draft.id && latest.snapshotHash === draft.snapshotHash &&
    latest.actorId !== draft.actorId ? latest : null;
  const checks = parsed.data.checks.map(check => {
    if (!approval || check.passed) return check;
    if (check.code === 'NOTE_CONTENT') return { code: check.code, passed: true,
      detail: 'Disclosure responses, applicability and note schedules in this snapshot were approved by independent content review ' + approval.id + '.' };
    if (check.code === 'EQUITY_SOURCE_LINEAGE') return { code: 'EQUITY_EVIDENCE_REVIEW', passed: true,
      detail: 'Equity movements rest on preparer-entered evidence references examined in independent content review ' +
        approval.id + '. They are reviewed manual evidence, not resolved to accepted general-ledger records.' };
    return check;
  });
  const unresolved = [...new Set(checks.filter(c => !c.passed).map(c => c.code))];
  const warnings = parsed.data.warnings.filter(w => !approval || !['NOTE_CONTENT_PENDING', 'EQUITY_READINESS_PENDING'].includes(w.code));
  return { checks, warnings, unresolved };
}
