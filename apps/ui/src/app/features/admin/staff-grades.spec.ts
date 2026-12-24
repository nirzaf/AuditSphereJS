import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { StaffGrades } from './staff-grades';

const url = '/api/ui/administration/staff-grades', [pat, sam] = [1, 2].map(n => `${n}`.repeat(8) + '-1111-4111-8111-111111111111') as [string, string];
const row = (grade: string, from: string, until: string | null, version = 1) => ({ id: pat, grade, from, until, version, recordedBy: 'Ada Admin', recordedAt: '2026-12-24T06:00:00.000Z' });
const answer = { today: '2026-12-24', people: [
  { userId: pat, name: 'Pat Partner', email: 'pat@pat.example', grades: ['ENGAGEMENT_PARTNER', 'AUDIT_MANAGER'], history: [row('AUDIT_MANAGER', '2027-02-01', null), row('ENGAGEMENT_PARTNER', '2020-01-01', '2027-02-01', 2)] },
  { userId: sam, name: 'Sam Staff', email: 'sam@pat.example', grades: ['AUDIT_SENIOR'], history: [] }] };

describe('staff grades', () => {
  afterEach(() => { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); TestBed.resetTestingModule(); });

  it('shows the grade now and next, and records a new one after a check', async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    TestBed.inject(SessionService).current.set({ userId: pat, firmId: pat, generation: '1', staff: true });
    const fixture = TestBed.createComponent(StaffGrades), http = TestBed.inject(HttpTestingController), host = fixture.nativeElement as HTMLElement;
    const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const choose = async (selector: string, value: string) => { const field = host.querySelector<HTMLSelectElement>(selector)!; field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true })); await settle(); };
    const submit = () => host.querySelector<HTMLButtonElement>('button[type=submit]')!;
    await settle(); http.expectOne(url).flush(answer); await settle();
    expect([...host.querySelectorAll('tbody tr')].map(item => [...item.children].map(cell => cell.textContent))).toEqual([['Pat Partner', 'Engagement Partner', 'Audit manager from 2027-02-01'], ['Sam Staff', 'None', '']]);
    await choose('#staff-grade-person', sam);
    expect(host.textContent).toContain('assign the Partner role first');
    expect([...host.querySelectorAll('#staff-grade-grade option')].map(item => item.textContent)).toEqual(['Choose', 'Audit senior']);
    await choose('#staff-grade-grade', 'AUDIT_SENIOR');
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle();
    expect(submit().disabled).toBe(false);
    // Another person starts again.
    await choose('#staff-grade-person', pat);
    expect(submit().disabled).toBe(true);
    await choose('#staff-grade-grade', 'NONE'); await choose('#staff-grade-from', '2027-03-01');
    host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); await settle();
    submit().click(); await settle();
    const request = http.expectOne({ method: 'POST', url });
    expect(request.request.body).toEqual({ userId: pat, grade: null, from: '2027-03-01', version: 1, reviewed: true });
    request.flush({ code: 'staff-grade.refused', message: 'Not possible.' }, { status: 400, statusText: 'Refused' }); await settle();
    expect(host.textContent).toContain('Not possible.');
    expect(host.querySelector<HTMLInputElement>('#staff-grade-from')!.value).toBe('2027-03-01');
  });
});
