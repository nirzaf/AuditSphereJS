import { afterEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../core/session';
import { EngagementLifecycle } from './engagement-lifecycle';
import {
  CANONICAL_STAGES,
  decodeEngagementLifecycleReport,
} from './engagement-lifecycle-contracts';

const id = '11111111-2222-3333-4444-555555555555';
const clientId = '66666666-7777-8888-9999-000000000000';

describe('Engagement lifecycle projection contracts (AS-COMP-02)', () => {
  it('defines the canonical eleven-state progression in sequential order', () => {
    expect(CANONICAL_STAGES).toHaveLength(11);
    expect(CANONICAL_STAGES.map((s) => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(CANONICAL_STAGES[0].key).toBe('LEAD_INGESTION');
    expect(CANONICAL_STAGES[4].key).toBe('PORTAL_ACTIVE_PLANNING');
    expect(CANONICAL_STAGES[9].key).toBe('COMPLIANCE_COUNTDOWN');
    expect(CANONICAL_STAGES[10].key).toBe('ARCHIVED_READ_ONLY');
  });

  it('decodes a valid lifecycle projection report truthfully', () => {
    const raw = {
      engagementId: id,
      clientId,
      clientName: 'Al-Rayyan Trading Co.',
      serviceRoute: 'Audit',
      summary: {
        canonicalStage: 'FIELDWORK_EXECUTION',
        stageLabel: 'Fieldwork Execution',
        stageIndex: 6,
        blockedReasons: [
          '2 substantive audit procedure(s) pending execution',
          'Open hold: Client pending PBC bank confirmation',
        ],
        responsibleRole: 'SeniorAuditor',
        deepLink: `/app/engagements/${id}/audit-fieldwork`,
        complianceCountdownDays: null,
        isArchived: false,
        isLegacyUnverified: false,
        complianceWarning: null,
        localArchiveState: null,
        providerProtectionState: null,
      },
      evaluatedAtUtc: '2026-10-06T12:00:00Z',
    };

    const decoded = decodeEngagementLifecycleReport(raw);
    expect(decoded.engagementId).toBe(id);
    expect(decoded.clientId).toBe(clientId);
    expect(decoded.clientName).toBe('Al-Rayyan Trading Co.');
    expect(decoded.summary.stageIndex).toBe(6);
    expect(decoded.summary.canonicalStage).toBe('FIELDWORK_EXECUTION');
    expect(decoded.summary.responsibleRole).toBe('SeniorAuditor');
    expect(decoded.summary.blockedReasons).toHaveLength(2);
    expect(decoded.summary.complianceCountdownDays).toBeNull();
    expect(decoded.summary.isArchived).toBe(false);
  });

  it('decodes compliance countdown state with remaining days', () => {
    const raw = {
      engagementId: id,
      clientId,
      clientName: 'Doha Construction LLC',
      serviceRoute: 'Audit',
      summary: {
        canonicalStage: 'COMPLIANCE_COUNTDOWN',
        stageLabel: 'Compliance Countdown',
        stageIndex: 10,
        blockedReasons: [],
        responsibleRole: 'EngagementPartner',
        deepLink: `/app/engagements/${id}/completion`,
        complianceCountdownDays: 45,
        isArchived: false,
        isLegacyUnverified: false,
        complianceWarning: 'Provider protection state is BLOCKED_EXTERNAL. AuditSphere does not claim provider immutability.',
        localArchiveState: 'SCHEDULED',
        providerProtectionState: 'BLOCKED_EXTERNAL',
      },
      evaluatedAtUtc: '2026-10-06T12:00:00Z',
    };

    const decoded = decodeEngagementLifecycleReport(raw);
    expect(decoded.summary.stageIndex).toBe(10);
    expect(decoded.summary.complianceCountdownDays).toBe(45);
    expect(decoded.summary.isArchived).toBe(false);
    expect(decoded.summary.localArchiveState).toBe('SCHEDULED');
    expect(decoded.summary.providerProtectionState).toBe('BLOCKED_EXTERNAL');
    expect(decoded.summary.complianceWarning).toContain('does not claim provider immutability');
  });

  it('fails closed when stage index is out of bounds', () => {
    const rawInvalidStage = {
      engagementId: id,
      clientId,
      clientName: 'Invalid Stage Entity',
      serviceRoute: 'Audit',
      summary: {
        canonicalStage: 'UNKNOWN',
        stageLabel: 'Unknown',
        stageIndex: 12,
        blockedReasons: [],
        responsibleRole: 'None',
        deepLink: '/app',
        complianceCountdownDays: null,
        isArchived: false,
        isLegacyUnverified: false,
        complianceWarning: null,
        localArchiveState: null,
        providerProtectionState: null,
      },
      evaluatedAtUtc: '2026-10-06T12:00:00Z',
    };

    expect(() => decodeEngagementLifecycleReport(rawInvalidStage)).toThrow(
      'Invalid lifecycle stage index bounds',
    );
  });

  it('fails closed when identifiers or timestamps are invalid', () => {
    const malformed = {
      engagementId: 'invalid-guid',
      clientId,
      clientName: 'Entity',
      serviceRoute: 'Audit',
      summary: {
        canonicalStage: 'LEAD_INGESTION',
        stageLabel: 'Lead Ingestion',
        stageIndex: 1,
        blockedReasons: [],
        responsibleRole: 'CommercialManager',
        deepLink: '/app',
        complianceCountdownDays: null,
        isArchived: false,
        isLegacyUnverified: false,
        complianceWarning: null,
        localArchiveState: null,
        providerProtectionState: null,
      },
      evaluatedAtUtc: 'not-a-timestamp',
    };

    expect(() => decodeEngagementLifecycleReport(malformed)).toThrow();
  });

  it('fails closed for an unknown provider protection state', () => {
    const raw = {
      engagementId: id,
      clientId,
      clientName: 'Entity',
      serviceRoute: 'Audit',
      summary: {
        canonicalStage: 'ARCHIVED_READ_ONLY', stageLabel: 'Archived (Read-Only)', stageIndex: 11,
        blockedReasons: [], responsibleRole: 'None', deepLink: '/app/records/archives',
        complianceCountdownDays: 0, isArchived: true, isLegacyUnverified: false,
        complianceWarning: 'Provider protection state is FUTURE_STATE.',
        localArchiveState: 'FROZEN', providerProtectionState: 'FUTURE_STATE',
      },
      evaluatedAtUtc: '2026-10-09T12:00:00Z',
    };

    expect(() => decodeEngagementLifecycleReport(raw)).toThrow();
  });
});

describe('Engagement lifecycle rendered projection', () => {
  const opportunityId = '99999999-9999-4999-8999-999999999999';
  const path = `/api/ui/engagements/${id}/lifecycle`;
  const deepLink = `/app/clients/${clientId}/assessment?opportunityId=${opportunityId}`;
  const stageOne = {
    engagementId: id, clientId, clientName: 'Synthetic entity', serviceRoute: 'Audit',
    summary: {
      canonicalStage: 'LEAD_INGESTION', stageLabel: 'Lead Ingestion', stageIndex: 1,
      blockedReasons: ['Synthetic scoped blocker'], responsibleRole: 'CommercialManager', deepLink,
      complianceCountdownDays: null, isArchived: false, isLegacyUnverified: false,
      complianceWarning: null, localArchiveState: null, providerProtectionState: null,
    },
    evaluatedAtUtc: '2026-10-06T12:00:00Z',
  };

  function open() {
    TestBed.configureTestingModule({
      imports: [EngagementLifecycle],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    const session = TestBed.inject(SessionService);
    session.current.set({ userId: id, firmId: clientId, generation: '1', staff: true });
    const fixture = TestBed.createComponent(EngagementLifecycle);
    fixture.componentRef.setInput('engagementId', id);
    fixture.detectChanges();
    TestBed.tick();
    return { fixture, session, http: TestBed.inject(HttpTestingController), host: fixture.nativeElement as HTMLElement };
  }

  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    TestBed.resetTestingModule();
  });

  it('preserves the exact opportunity query parameter in the rendered stage-one action', () => {
    const { fixture, http, host } = open();
    http.expectOne({ method: 'GET', url: path }).flush(stageOne);
    fixture.detectChanges();
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain(CANONICAL_STAGES[0].label);
    const action = host.querySelector<HTMLAnchorElement>('article a');
    expect(action?.textContent).toContain('Proceed to action');
    expect(action?.getAttribute('href')).toBe(deepLink);
    expect(action?.pathname).toBe(`/app/clients/${clientId}/assessment`);
    expect(new URLSearchParams(action?.search).get('opportunityId')).toBe(opportunityId);
  });

  it('takes authorized managers from a just-activated engagement to its exact planning workspace', () => {
    const { fixture, http, host } = open();
    const plan = '/app/engagements/' + id + '/audit-plan';
    http.expectOne(path).flush({ ...stageOne, summary: {
      ...stageOne.summary, canonicalStage: 'PORTAL_ACTIVE_PLANNING', stageLabel: 'Portal Active & Planning', stageIndex: 5,
      deepLink: plan, responsibleRole: 'AuditManager',
      blockedReasons: ['Trial balance intake and acceptance required', 'Materiality calculation and formal Partner planning approval required'],
    } });
    fixture.detectChanges();
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain(CANONICAL_STAGES[4].label);
    expect(host.querySelector<HTMLAnchorElement>('article a')?.getAttribute('href')).toBe(plan);
    expect(host.textContent).toContain('Trial balance intake and acceptance required');
    expect(host.textContent).toContain('Materiality calculation and formal Partner planning approval required');
    http.expectNone(request => request.method !== 'GET');
  });

  it('states unsupported evidence after a server 409 without leaving a prior progress view', () => {
    const { fixture, http, host } = open();
    http.expectOne(path).flush(stageOne);
    fixture.detectChanges();
    expect(host.querySelector('.stages-stepper')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('button')!.click();
    http.expectOne(path).flush({ code: 'lifecycle.evidence-unsupported' }, { status: 409, statusText: 'Conflict' });
    fixture.detectChanges();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      'This lifecycle view does not yet support the evidence recorded for this engagement.',
    );
    expect(host.querySelector('.stages-stepper, article, a')).toBeNull();
    expect(host.textContent).not.toContain('Synthetic scoped blocker');
  });

  it('keeps the server-redacted stage free of action or blocker details and clears it on sign-out', () => {
    const { fixture, http, host, session } = open();
    http.expectOne(path).flush({ ...stageOne, summary: { ...stageOne.summary, blockedReasons: [], deepLink: '' } });
    fixture.detectChanges();
    expect(host.querySelector('[aria-current="step"]')).not.toBeNull();
    expect(host.querySelector('article a, .blockers-section')).toBeNull();

    host.querySelector<HTMLButtonElement>('button')!.click();
    const pending = http.expectOne(path);
    session.current.set(null);
    TestBed.tick();
    fixture.detectChanges();
    expect(pending.cancelled).toBe(true);
    expect(host.querySelector('.stages-stepper, article, a, [role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('Evaluating engagement progression');
    http.expectNone(path);
  });
});
