import { describe, expect, it } from 'bun:test';
import { archiveDeadline, archiveRetryClock, consistentArchiveSchedule, retainedArchiveDueAt } from '../src/modules/governance/compliance-archive-deadline.js';
import { archiveAssemblyClock } from '../src/modules/reporting/archive-assembly-clock.js';

const opinion = { id: 'current-opinion', reportDigest: 'current-retained-report' };
const approval = { opinionRecordId: opinion.id, reportSha256: opinion.reportDigest, reportDate: null, approvedAt: new Date('2026-12-31T21:59:00-03:00') };
const deadline = { id: 'existing-schedule', releaseTransitionId: 'committed-release', state: 'SCHEDULED', dueAt: new Date('2027-03-04T08:00:00Z'), failedAt: null, completedAt: null };
const scope = { opinion, approval: null, deadline: null, now: new Date('2027-01-05T00:00:00Z'),
  frozen: false, lockedAt: null, engagementState: 'PARTNER_REVIEW', openHolds: 0, rules: { fileTargetDays: '45', keepYears: '10' } };

describe('D02 truthful archive assembly clock readback', () => {
  it('retains failed legacy schedules for review without offering a retry until release is recorded', () => {
    const failed = { ...deadline, state: 'FAILED', failedAt: deadline.dueAt };
    const countdown = { ...scope, engagementState: 'COMPLIANCE_COUNTDOWN', now: deadline.dueAt };
    const missing = archiveAssemblyClock({ ...countdown, deadline: { ...failed, releaseTransitionId: null } });
    expect(missing).toMatchObject({ deadlineId: failed.id, state: 'OVERDUE', rearmable: false });
    expect(missing?.escalation).toContain('release transition is missing');
    expect(archiveAssemblyClock({ ...countdown, deadline: failed })?.rearmable).toBe(true);
  });

  it('uses only consistent retained signature evidence when the schedule is unavailable', () => {
    const basis = { reportSignedAt: '2024-01-01T23:59:59.999Z', archiveDueAt: '2024-03-01T00:00:00.000Z' };
    expect(retainedArchiveDueAt(basis)?.toISOString()).toBe(basis.archiveDueAt);
    for (const record of [null, {}, { archiveDueAt: basis.archiveDueAt }, { ...basis, reportSignedAt: 'invalid' },
      { ...basis, reportSignedAt: '2024-02-30T00:00:00.000Z' }, { ...basis, archiveDueAt: '2024-03-02T00:00:00.000Z' }])
      expect(retainedArchiveDueAt(record)).toBeNull();
  });

  it('does not turn an unsigned opinion, an earlier approval, or a different version into a current clock', () => {
    expect(archiveAssemblyClock(scope)).toBeNull();
    expect(archiveAssemblyClock({ ...scope, approval: { ...approval, opinionRecordId: 'historical-opinion' } })).toBeNull();
    expect(archiveAssemblyClock({ ...scope, approval: { ...approval, reportSha256: 'superseded-report' } })).toBeNull();
  });

  it('closes the file 60 days after the earlier of the report and signature dates, at Doha midnight', () => {
    const due = (reportDate: string, approvedAt: string) =>
      archiveDeadline({ reportDate: new Date(reportDate), approvedAt: new Date(approvedAt) }).toISOString();
    expect(due('2026-12-20', '2026-12-31T12:00:00Z')).toBe('2027-02-17T21:00:00.000Z');
    // 21:30 UTC is already the next day in Doha.
    expect(due('2027-01-01', '2026-12-31T21:30:00Z')).toBe('2027-03-01T21:00:00.000Z');
    expect(due('2027-01-05', '2026-12-31T12:00:00Z')).toBe('2027-02-28T21:00:00.000Z');
    const view = archiveAssemblyClock({ ...scope, approval: { ...approval, reportDate: new Date('2026-12-20') } });
    expect(view).toMatchObject({ reportDate: '2026-12-20', reportSignedAt: '2027-01-01T00:59:00.000Z', signaturePolicyDueAt: '2027-02-17T21:00:00.000Z',
      targetAt: '2027-02-02T21:00:00.000Z', targetPassed: false, keepYears: 10 });
    const strict = { ...scope, approval: { ...approval, reportDate: new Date('2026-12-20') }, rules: { fileTargetDays: '10', keepYears: '12' } };
    expect(archiveAssemblyClock(strict)).toMatchObject({ targetAt: '2026-12-29T21:00:00.000Z', targetPassed: true, keepYears: 12 });
    expect(archiveAssemblyClock({ ...strict, frozen: true })).toMatchObject({ targetAt: null, targetPassed: false });
    const basis = { reportDate: '2026-12-20', reportSignedAt: '2027-01-01T00:59:00.000Z', archiveDueAt: '2027-02-17T21:00:00.000Z' };
    expect(retainedArchiveDueAt(basis)?.toISOString()).toBe(basis.archiveDueAt);
    for (const record of [{ ...basis, reportDate: '2026-12-21' }, { ...basis, reportDate: null }, { ...basis, reportDate: '2026-02-30' },
      { reportSignedAt: basis.reportSignedAt, archiveDueAt: basis.archiveDueAt }])
      expect(retainedArchiveDueAt(record)).toBeNull();
  });

  it('keeps the original UTC target, not a timer, for a signature recorded without a report date, across the end of the year', () => {
    const view = archiveAssemblyClock({ ...scope, approval, now: new Date('2027-03-19T01:02:03Z') });
    expect(view).toMatchObject({ state: 'NOT_SCHEDULED', reportSignedAt: '2027-01-01T00:59:00.000Z',
      signaturePolicyDueAt: '2027-03-02T00:00:00.000Z', dueAt: null, policyDueBeforeScheduled: false,
      overdue: false, holdDeferred: false, rearmable: false, deadlineId: null });
  });

  it('keeps the recorded enforcement instant distinct and flags an earlier signature-policy target', () => {
    const view = archiveAssemblyClock({ ...scope, approval, deadline, engagementState: 'COMPLIANCE_COUNTDOWN' });
    expect(view).toMatchObject({ state: 'SCHEDULED', dueAt: '2027-03-04T08:00:00.000Z',
      signaturePolicyDueAt: '2027-03-02T00:00:00.000Z', policyDueBeforeScheduled: true,
      deadlineId: 'existing-schedule', deadlineState: 'SCHEDULED', overdue: false });
    expect(archiveAssemblyClock({ ...scope, approval, deadline: { ...deadline, dueAt: new Date('2027-03-02T00:00:00Z') } })?.policyDueBeforeScheduled).toBe(false);
  });

  it('retains the overdue scheduled evidence during a hold even if current signature metadata is unavailable', () => {
    const view = archiveAssemblyClock({ ...scope, approval: null, deadline, openHolds: 1,
      engagementState: 'COMPLIANCE_COUNTDOWN', now: new Date('2027-03-05T08:00:00Z') });
    expect(view).toMatchObject({ state: 'OVERDUE', reportSignedAt: null, signaturePolicyDueAt: null,
      dueAt: '2027-03-04T08:00:00.000Z', deadlineId: 'existing-schedule', overdue: true, holdDeferred: true, daysOverdue: 1 });
  });

  it('preserves the frozen record without inferring a freeze timestamp from an opinion or scheduled due date', () => {
    const historic = archiveAssemblyClock({ ...scope, frozen: true, engagementState: 'ARCHIVED_READ_ONLY' });
    expect(historic).toMatchObject({ state: 'FROZEN', reportSignedAt: null, dueAt: null, frozenAt: null, overdue: false });
    const completedAt = new Date('2027-03-04T07:12:00Z');
    const completed = { ...deadline, state: 'COMPLETED', completedAt };
    const pending = archiveAssemblyClock({ ...scope, engagementState: 'COMPLIANCE_COUNTDOWN', deadline: completed });
    expect(pending).toMatchObject({ overdue: false, frozenAt: null, rearmable: false });
    expect(pending?.escalation).toContain('completed without a committed freeze');
    const archived = { ...scope, frozen: true, engagementState: 'ARCHIVED_READ_ONLY', deadline: completed };
    expect(archiveAssemblyClock(archived)?.escalation).toBeNull();
    expect(archiveAssemblyClock(archived)).toMatchObject({ frozenAt: null, deadlineCompletedAt: completedAt.toISOString() });
    const lockedAt = new Date('2027-03-03T11:00:00Z');
    expect(archiveAssemblyClock({ ...archived, lockedAt })).toMatchObject({ state: 'FROZEN', dueAt: deadline.dueAt.toISOString(),
      frozenAt: lockedAt.toISOString(), deadlineCompletedAt: completedAt.toISOString(), overdue: false });
    expect(archiveAssemblyClock({ ...archived, lockedAt, deadline: null })?.frozenAt).toBe(lockedAt.toISOString());
    expect(archiveAssemblyClock({ ...scope, deadline, lockedAt })?.frozenAt).toBeNull();
  });
});

it('checks signed deadline evidence without recasting legacy schedules or Partner retries', () => {
  const engagementId = crypto.randomUUID();
  const finalReleaseTransitionId = crypto.randomUUID();
  const clock = { engagementId, finalReleaseTransitionId, signatureApprovalId: crypto.randomUUID(),
    reportSignedAt: '2024-01-01T22:00:00.000Z', archiveDueAt: '2024-03-01T00:00:00.000Z' };
  const due = new Date(clock.archiveDueAt);
  for (const payload of [{}, { engagementId }, { engagementId, finalReleaseTransitionId, rearmOf: crypto.randomUUID() }, clock])
    expect(consistentArchiveSchedule(payload, engagementId, due)).toBe(true);
  for (const key of Object.keys(clock)) {
    const partial = Object.fromEntries(Object.entries(clock).filter(([name]) => name !== key));
    expect(consistentArchiveSchedule(partial, engagementId, due)).toBe(false);
  }
  for (const payload of [null, [], 'invalid', { ...clock, engagementId: crypto.randomUUID() }, { ...clock, reportSignedAt: 'invalid' }])
    expect(consistentArchiveSchedule(payload, engagementId, due)).toBe(false);
  for (const delta of [-1, 1])
    expect(consistentArchiveSchedule(clock, engagementId, new Date(due.getTime() + delta))).toBe(false);
});

it('keeps only committed signature evidence on retries and rejects conflicting or incomplete dates', () => {
  const due = new Date('2024-03-01T00:00:00.000Z');
  const clock = { signatureApprovalId: crypto.randomUUID(), reportSignedAt: '2024-01-01T22:00:00.000Z', archiveDueAt: due.toISOString() };
  expect(archiveRetryClock({ ...clock, actorId: crypto.randomUUID(), rationale: 'private' }, due)).toEqual(clock);
  expect(archiveRetryClock({ legacy: true }, due)).toEqual({});
  expect(archiveRetryClock(clock, new Date('2024-02-29T00:00:00.000Z'))).toBeNull();
  for (const evidence of [undefined, null, [], { reportSignedAt: clock.reportSignedAt }, { ...clock, signatureApprovalId: null }])
    expect(archiveRetryClock(evidence, due)).toBeNull();
});
