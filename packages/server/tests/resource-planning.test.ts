import { createHash } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import {
  buildWeekCells, dailyCapacityMinutes, isoDay, normalizeSkills, parseDay, utilizationPercent, weekRange, weekStartDay,
} from '../src/modules/practice/resource-planning.js';
import { canonicalPlanningFields, emptyFields, planningRequestHash } from '../src/modules/practice/resource-planning-commands.js';
import {
  certificationApplicable, certificationRequestDigest, certificationSourceDigest, roundTripUtc,
} from '../src/modules/practice/resource-certification-reviews.js';
import {
  certificationReviewInput, planningCommandInput, sourceDecimal, staffProfileInput,
} from '../src/modules/practice/resource-planning-input.js';

const day = (value: string) => parseDay(value)!;
const userId = '0190f1a2-0000-7000-8000-000000000001';

describe('resource planning arithmetic', () => {
  it('rounds utilization as the source decimal Math.Round to one place, half to even', () => {
    expect(utilizationPercent(1200, 2400)).toBe('50');
    expect(utilizationPercent(1, 3)).toBe('33.3');
    expect(utilizationPercent(2, 3)).toBe('66.7');
    expect(utilizationPercent(5, 400)).toBe('1.2');
    expect(utilizationPercent(15, 400)).toBe('3.8');
    expect(utilizationPercent(3, 2)).toBe('150');
    expect(utilizationPercent(1, 8)).toBe('12.5');
  });

  it('spreads weekly capacity over the Sunday to Thursday week, remainder minutes first', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(d => dailyCapacityMinutes(2402, d))).toEqual([481, 481, 480, 480, 480, 0, 0]);
    expect(dailyCapacityMinutes(0, 0)).toBe(0);
  });

  it('weeks start on Sunday and ranges stay within 1 to 12 supported weeks', () => {
    expect(isoDay(weekStartDay(day('2026-12-17')))).toBe('2026-12-13');
    expect(weekRange(day('2026-12-17'), 13)).toBeNull();
    expect(weekRange(day('0001-01-01'), 1)).toBeNull();
    expect(parseDay('2026-02-29')).toBeNull();
    expect(parseDay('2026-1-05')).toBeNull();
  });

  it('caps leave at each working day capacity and never counts overlapping leave twice beyond that day', () => {
    const start = day('2026-12-13');
    const [cell] = buildWeekCells(2400, [
      { startDate: start, endDate: start + 1, minutesPerDay: 480 },
      { startDate: start, endDate: start, minutesPerDay: 480 },
      { startDate: start + 5, endDate: start + 6, minutesPerDay: 480 },
    ], [{ weekStart: start, plannedMinutes: 1500 }], [{ workDate: start + 2, minutes: 120 }], start, 1);
    expect(cell).toEqual({
      weekStart: '2026-12-13', capacityMinutes: 1440, unavailableMinutes: 960, plannedMinutes: 1500, approvedActualMinutes: 120,
      plannedUtilizationPercent: '104.2', actualUtilizationPercent: '8.3', overAllocated: true, approvedBillableMinutes: 120,
    });
  });

  it('normalizes skills to distinct upper-case labels', () => {
    expect(normalizeSkills(' ifrs, Tax ,,IFRS, audit ')).toBe('IFRS,TAX,AUDIT');
    expect(normalizeSkills(null)).toBe('');
  });
});

describe('reviewed planning fields', () => {
  it('canonicalizes exactly one action kind and refuses stray fields', () => {
    const profile = canonicalPlanningFields({
      ...emptyFields(' profile ', userId), department: ' Audit ', skills: 'tax, ifrs', weeklyCapacityMinutes: 2400,
      targetUtilizationPercent: '75.50',
    });
    expect(profile).toEqual({
      ...emptyFields('PROFILE', userId), department: 'Audit', skills: 'TAX,IFRS', weeklyCapacityMinutes: 2400,
      targetUtilizationPercent: '75.5',
    });
    expect(Object.keys(profile!)).toEqual(Object.keys(emptyFields(null, userId)));
    expect(canonicalPlanningFields({ ...profile!, name: 'stray' })).toBeNull();
    expect(canonicalPlanningFields({ ...profile!, targetUtilizationPercent: '75.555' })).toBeNull();
    expect(canonicalPlanningFields({ ...profile!, targetUtilizationPercent: '-1' })).toBeNull();
    expect(canonicalPlanningFields({ ...profile!, weeklyCapacityMinutes: 4801 })).toBeNull();
    expect(canonicalPlanningFields({ ...profile!, department: 'Audit\u0007' })).toBeNull();
    expect(canonicalPlanningFields({ ...profile!, userId: '00000000-0000-0000-0000-000000000000' })).toBeNull();
  });

  it('moves an allocation week to its Sunday and keeps UNASSIGNED for removals only', () => {
    const base = { ...emptyFields('allocation', userId), engagementId: userId, weekStart: '2026-12-16', plannedMinutes: 600, phase: 'fieldwork' };
    expect(canonicalPlanningFields(base)).toEqual({
      ...emptyFields('ALLOCATION', userId), engagementId: userId, weekStart: '2026-12-13', plannedMinutes: 600, phase: 'FIELDWORK', riskArea: null,
    });
    expect(canonicalPlanningFields({ ...base, phase: 'UNASSIGNED' })).toBeNull();
    expect(canonicalPlanningFields({ ...base, phase: 'UNASSIGNED', plannedMinutes: 0 })?.phase).toBe('UNASSIGNED');
    expect(canonicalPlanningFields({ ...base, riskArea: ' Revenue ' })?.riskArea).toBe('Revenue');
    expect(canonicalPlanningFields({ ...base, engagementId: null })).toBeNull();
  });

  it('binds the request hash to the actor session generation and the canonical fields', () => {
    const fields = canonicalPlanningFields({ ...emptyFields('certification', userId), name: 'ACCA' })!;
    const actor = { userId, firmId: userId, generation: '1' };
    const hash = planningRequestHash(actor, userId, fields);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(planningRequestHash({ ...actor, generation: '2' }, userId, fields)).not.toBe(hash);
  });

  it('decodes command requests case-insensitively with strict dates and value types', () => {
    const request = planningCommandInput({ RequestId: userId.toUpperCase(), Fields: { Kind: 'AVAILABILITY', UserId: userId, StartDate: '2026-12-20' } });
    expect(request.requestId).toBe(userId);
    expect(request.fields?.startDate).toBe('2026-12-20');
    expect(request.reviewed).toBe(false);
    expect(() => planningCommandInput({ requestId: userId, fields: { startDate: '2026-12-20T00:00:00' } })).toThrow();
    expect(() => planningCommandInput({ requestId: userId, fields: { userId: null } })).toThrow();
    expect(() => planningCommandInput({ requestId: userId, reviewed: 'true' })).toThrow();
    expect(staffProfileInput({ userId, weeklyCapacityMinutes: 60 }).targetUtilizationPercent).toBeNull();
  });

  it('parses the route decimal like the source TryDecimal', () => {
    expect(sourceDecimal('75.5')?.toString()).toBe('75.5');
    expect(sourceDecimal('-.5')?.toString()).toBe('-0.5');
    expect(sourceDecimal(' 75')).toBeNull();
    expect(sourceDecimal('1e2')).toBeNull();
    expect(sourceDecimal('1,000')).toBeNull();
  });
});

describe('certification review identities', () => {
  const source = {
    id: '0190f1a2-0000-7000-8000-0000000000aa', firmId: '0190f1a2-0000-7000-8000-0000000000bb', userId,
    name: 'Chartered <Accountant> & Tax+', issuer: null, expiresOn: new Date('2027-06-30T00:00:00Z'),
    recordedAt: new Date('2026-12-15T15:27:50.123Z'), recordedByUserId: '0190f1a2-0000-7000-8000-0000000000cc',
  };

  it('writes the instant in the .NET round-trip format', () => {
    expect(roundTripUtc(new Date('2026-12-15T15:27:50.123Z'))).toBe('2026-12-15T15:27:50.1230000+00:00');
    expect(roundTripUtc(new Date('2026-12-15T15:27:50Z'))).toBe('2026-12-15T15:27:50.0000000+00:00');
  });

  it('digests the source snapshot as Utf8JsonWriter writes it', () => {
    const json = `{"schemaVersion":1,"id":"${source.id}","firmId":"${source.firmId}","userId":"${userId}",` +
      '"name":"Chartered \\u003CAccountant\\u003E \\u0026 Tax\\u002B","issuer":null,"expiresOn":"2027-06-30",' +
      `"recordedAt":"2026-12-15T15:27:50.1230000\\u002B00:00","recordedByUserId":"${source.recordedByUserId}"}`;
    expect(certificationSourceDigest(source)).toBe(createHash('sha256').update(json).digest('hex'));
  });

  it('digests the decision request with PascalCase members and a numeric revision', () => {
    const actor = { userId: source.recordedByUserId, firmId: source.firmId };
    const request = {
      certificationId: source.id, requestId: userId, sourceDigest: 'a'.repeat(64), expectedRevision: 9_007_199_254_740_993n,
      decision: 'verified', evidenceReference: 'ref', reason: 'ok',
    };
    const json = `{"Version":1,"FirmId":"${source.firmId}","UserId":"${actor.userId}","CertificationId":"${source.id}",` +
      `"SourceDigest":"${'a'.repeat(64)}","ExpectedRevision":9007199254740993,"Decision":"VERIFIED","EvidenceReference":"ref","Reason":"ok"}`;
    expect(certificationRequestDigest(actor, request, 'VERIFIED', 'ref', 'ok')).toBe(createHash('sha256').update(json).digest('hex'));
  });

  it('applies only an independent current VERIFIED decision on the exact source', () => {
    const verified = {
      id: userId, firmId: source.firmId, certificationId: source.id, revision: 1n, subjectUserId: userId, decision: 'VERIFIED',
      reviewedByUserId: '0190f1a2-0000-7000-8000-0000000000dd', reviewedAt: new Date('2026-12-15T16:00:00Z'), evidenceReference: 'ref',
      reason: 'ok', sourceDigest: certificationSourceDigest(source),
    };
    const today = day('2026-12-16');
    expect(certificationApplicable(source, verified, today)).toBe(true);
    expect(certificationApplicable(source, { ...verified, decision: 'REJECTED' }, today)).toBe(false);
    expect(certificationApplicable(source, { ...verified, reviewedByUserId: source.recordedByUserId }, today)).toBe(false);
    expect(certificationApplicable(source, verified, day('2027-07-01'))).toBe(false);
    expect(certificationApplicable({ ...source, name: 'Changed' }, verified, today)).toBe(false);
  });

  it('accepts only a digits-only signed 64-bit expected revision', () => {
    expect(certificationReviewInput({ expectedRevision: '3', reviewed: true }).request?.expectedRevision).toBe(3n);
    expect(certificationReviewInput({ expectedRevision: '+3' }).request).toBeNull();
    expect(certificationReviewInput({ expectedRevision: '9223372036854775808' }).request).toBeNull();
    expect(() => certificationReviewInput({ expectedRevision: 3 })).toThrow();
  });
});
