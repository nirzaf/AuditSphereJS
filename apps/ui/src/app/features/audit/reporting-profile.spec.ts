import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { ReportingProfile, reportingFields } from './reporting-profile.js';

const engagementId = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const url = '/api/ui/engagements/' + engagementId + '/audit-plan/reporting-profile';
const values = { framework: 'Synthetic framework', edition: '2026', periodRule: 'Calendar year',
  accountingMethod: 'Accrual', reviewHierarchy: 'Independent review', templateFamily: 'Annual' };
const profile = { ...values, revision: 1, status: 'REVIEW_REQUIRED' };
const data = { engagementId, periodStart: '2026-01-01', periodEnd: '2026-12-31', currency: 'QAR', expectedDigest: 'a'.repeat(64), profile };

describe('Reporting profile workspace', () => {
  afterEach(() => {
    try { TestBed.inject(HttpTestingController).verify(); }
    finally { TestBed.resetTestingModule(); }
  });

  function render(payload: object) {
    TestBed.configureTestingModule({ imports: [ReportingProfile], providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: other, firmId: other, generation: '1', staff: true });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(ReportingProfile);
    f.componentRef.setInput('engagementId', engagementId);
    f.detectChanges();
    const page = f.nativeElement as HTMLElement;
    expect(page.textContent).toContain('Loading reporting profile');
    http.expectOne(url).flush(payload);
    f.detectChanges();
    const enter = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      f.detectChanges();
    };
    return { f, page, http, enter };
  }

  it.each([{ engagementId: other }, { expectedDigest: '' }, { profile: { ...profile, revision: 0 } },
    { profile: { ...profile, status: 'UNKNOWN' } }])('refuses an inconsistent read %o', patch => {
    const { page } = render({ ...data, ...patch });
    expect(page.querySelector('[role=alert]')).toBeTruthy();
    expect(page.querySelector('input')).toBeNull();
    expect(page.textContent).not.toContain(values.framework);
  });

  it('requires all fields and fresh confirmation for the first revision', async () => {
    const { f, page, http, enter } = render({ ...data, profile: null });
    await f.whenStable();
    const checkbox = page.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(checkbox.disabled).toBe(true);
    const field = (label: string) => Array.from(page.querySelectorAll('label')).find(item => item.textContent?.trim() === label)!
      .querySelector('input')!;
    for (const { key, label } of reportingFields) if (key !== 'currency') enter(field(label), values[key]);
    await f.whenStable();
    f.detectChanges();
    expect(checkbox.disabled).toBe(false);
    checkbox.click();
    f.detectChanges();
    const submit = page.querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(submit.disabled).toBe(false);
    enter(field('Edition'), '2027');
    await f.whenStable();
    f.detectChanges();
    expect(submit.disabled).toBe(true);
    expect(checkbox.disabled).toBe(false);
    checkbox.click();
    f.detectChanges();
    submit.click();
    submit.click();
    const request = http.expectOne({ url, method: 'POST' });
    expect(request.request.body).toEqual({ ...values, edition: '2027', action: 'CREATE', expectedDigest: data.expectedDigest, confirmed: true });
    request.flush({ revision: 2 });
    await f.whenStable();
    f.detectChanges();
    expect(page.textContent).toContain('result is uncertain');
  });

  it.each([409, 503])('requires a new read after a %i decision response', async status => {
    const { f, page, http, enter } = render(data);
    enter(page.querySelector<HTMLInputElement>('input')!, 'Synthetic reference');
    page.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    f.detectChanges();
    page.querySelector('button')!.click();
    const request = http.expectOne({ url, method: 'POST' });
    expect(request.request.body).toEqual({ action: 'RECORD_APPROVAL', expectedDigest: data.expectedDigest,
      confirmed: true, evidenceReference: 'Synthetic reference' });
    request.flush({}, { status, statusText: 'Refused' });
    await f.whenStable();
    f.detectChanges();
    expect(page.textContent).toContain(status === 409 ? 'change was refused' : 'result is uncertain');
    expect(page.querySelector('input')).toBeNull();
    page.querySelector('button')!.click();
    http.expectOne({ url, method: 'GET' }).flush({ ...data, profile: { ...profile, status: 'REVIEWED' } });
    f.detectChanges();
    expect(page.textContent).toContain('Method-owner approval recorded');
    expect(page.querySelector('input')).toBeNull();
  });
});
