import { Type } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { decode } from '../../core/decode';
import { SessionService } from '../../core/session';
import { FirmSetup } from './firm-setup';
import { SettingsCentre } from './settings-centre';
import { exportSettings, importSettings, inForce, layersOf, settingsView } from './settings-contracts';

const id = '11111111-1111-4111-8111-111111111111', engagementId = '22222222-2222-4222-8222-222222222222';
const setting = (key: string, label: string, standard: string, min: string, max: string, levels = ['FIRM'], unit = 'years') =>
  ({ key, label, description: `About ${label}.`, unit, kind: unit === '%' ? 'percent' : 'whole', standard, min, max, levels, impact: 'Counts at once.', reason: 'Adopted.' });
const scope = (scopeKey: string, version = 0, overrides: Record<string, string> = {}) => ({ scopeKey, version, overrides });
const wide = ['FIRM', 'SERVICE', 'ENGAGEMENT'];
const revision = (category: string, version: number, overrides: Record<string, string>, more = {}) => ({ id: `33333333-3333-4333-8333-33333333333${version}`, category, scopeKey: 'FIRM', version, overrides,
  reason: 'Agreed', effectiveFrom: '2026-12-24T06:00:00.000Z', waiting: false, approvedBy: 'Pat Partner', approvedAt: '2026-12-24T06:00:00.000Z', ...more });
const view = (more = {}) => ({
  engagement: null, services: ['FinancialStatementAudit'], historyComplete: true,
  categories: [
    { category: 'MATERIALITY', label: 'Materiality', approver: 'PARTNER', canApprove: true, canApproveEngagement: false, scopes: [scope('FIRM', 1, { performanceMax: '70' }), scope('SERVICE:FinancialStatementAudit')],
      settings: [setting('performanceMax', 'Performance materiality: highest', '75', '50', '75', wide, '%')] },
    { category: 'QUALITY', label: 'Quality and audit files', approver: 'PARTNER', canApprove: true, canApproveEngagement: false, scopes: [scope('FIRM', 2, { keepYears: '20' }), scope('SERVICE:FinancialStatementAudit')],
      settings: [setting('keepYears', 'How long audit files are kept', '10', '10', '50')] },
    { category: 'SECURITY', label: 'Sign-in and security', approver: 'ADMINISTRATOR', canApprove: false, canApproveEngagement: false, scopes: [scope('FIRM'), scope('SERVICE:FinancialStatementAudit')],
      settings: [setting('staffSessionHours', 'Staff sign-in lasts', '8', '1', '8', ['FIRM'], 'hours')] },
  ],
  history: [revision('QUALITY', 2, { keepYears: '20' }), revision('QUALITY', 1, { keepYears: '12' })], ...more,
});

function open<T>(component: Type<T>, query: Record<string, string> = {}) {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: ActivatedRoute, useValue: { queryParamMap: of(convertToParamMap(query)) } }] });
  TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
  const fixture = TestBed.createComponent(component), host = fixture.nativeElement as HTMLElement;
  const settle = async () => { for (let i = 0; i < 2; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
  requests = TestBed.inject(HttpTestingController);
  return { http: requests, component: fixture.componentInstance, host, settle, text: () => host.textContent!.replace(/\s+/g, ' '),
    enter: async (selector: string, value: string, event = 'input') => { const field = host.querySelector<HTMLInputElement>(selector)!; field.value = value; field.dispatchEvent(new Event(event, { bubbles: true })); await settle(); },
    press: async (name: string) => { [...host.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent)!.trim() === name)!.click(); await settle(); } };
}
const setup = { items: [{ code: 'LETTERHEAD', done: true }, { code: 'QUALITY_PARTNER', done: false }, { code: 'EMAIL', done: false }] };
let requests: HttpTestingController | null = null;
afterEach(() => { requests?.verify({ ignoreCancelled: true }); requests = null; TestBed.resetTestingModule(); });

describe('the settings centre', () => {
  const url = '/api/ui/settings';

  it('shows each change before it is approved, keeps the input after a refusal and reloads after the approval', async () => {
    const { http, component, host, settle, text, enter, press } = open(SettingsCentre);
    await settle(); http.expectOne(url).flush(view()); await settle(); http.expectOne(`${url}/firm-setup`).flush(setup); await settle();
    expect(text()).toContain('Now 20 years (Whole firm). Recommended 10. Limits 10 to 50.');
    expect(text()).toContain('Now 8 hours (recommended).');
    expect(host.querySelector<HTMLInputElement>('#setting-staffSessionHours')!.disabled).toBe(true);
    expect(text()).not.toContain('Changes to approve');
    await enter('#setting-keepYears', '25');
    expect(text()).toContain('One change waits for your approval');
    expect([...host.querySelectorAll('tbody tr')].map(row => row.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['Quality and audit files, Whole firmHow long audit files are kept20 years25 years']);
    const submit = () => host.querySelector<HTMLButtonElement>('form button[type=submit]')!;
    await enter('textarea[name=reason]', ' A client contract '); expect(submit().disabled).toBe(true);
    host.querySelector<HTMLInputElement>('input[name=approved]')!.click(); await settle(); expect(submit().disabled).toBe(false);
    submit().click(); await settle();
    const refused = http.expectOne({ method: 'POST', url: `${url}/approvals` });
    expect(refused.request.body).toEqual({ changes: [{ category: 'QUALITY', serviceRoute: null, engagementId: null, version: 2, overrides: { keepYears: '25' } }], effectiveFrom: null, reason: 'A client contract', approved: true });
    refused.flush({ code: 'request.invalid', message: 'Too much.' }, { status: 400, statusText: 'Refused' }); await settle();
    expect(text()).toContain('Too much.'); expect(host.querySelector<HTMLInputElement>('#setting-keepYears')!.value).toBe('25');
    await enter('input[name=start]', '2027-02-01');
    submit().click(); await settle();
    const saved = http.expectOne({ method: 'POST', url: `${url}/approvals` });
    expect(saved.request.body.effectiveFrom).toBe('2027-02-01');
    saved.flush({ value: { saved: [] } }); await settle(); http.expectOne(url).flush(view()); await settle();
    expect(text()).toContain('Approved. The settings start on 2027-02-01.');
    expect(await component.confirmNavigation()).toBe(true);
    await press('Use the recommended value: How long audit files are kept');
    expect(text()).toContain('20 yearsrecommended value');
    await press('Discard the changes'); expect(text()).not.toContain('Changes to approve');
    await press('Use the values of Quality and audit files, Whole firm, version 1');
    expect(text()).toContain('20 years12 years');
  });

  it('finds settings here and elsewhere, and offers a service only what it may change', async () => {
    const { http, host, settle, text, enter } = open(SettingsCentre);
    await settle(); http.expectOne(url).flush(view()); await settle(); http.expectOne(`${url}/firm-setup`).flush(setup); await settle();
    await enter('input[name=find]', 'hourly rates');
    expect(text()).toContain('No business rule matches.');
    expect([...host.querySelectorAll('.other a')].map(link => link.textContent)).toEqual(['Charge-out rates']);
    await enter('input[name=find]', '');
    await enter('select[name=place]', 'SERVICE:FinancialStatementAudit', 'change');
    expect(host.querySelector('#setting-keepYears')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('#setting-performanceMax')!.placeholder).toBe('70');
    expect(text()).toContain('Leave a field empty to follow the firm.');
  });

  it('opens the rules of one engagement, which only its Engagement Partner changes', async () => {
    const { http, host, settle, text } = open(SettingsCentre, { engagementId });
    await settle();
    const base = view(), own = `ENGAGEMENT:${engagementId}`;
    http.expectOne(`${url}?engagementId=${engagementId}`).flush({ ...base, engagement: { id: engagementId, name: 'Audit 2026', clientName: 'Gulf Trading', serviceRoute: 'FinancialStatementAudit' }, history: [],
      categories: base.categories.map(category => ({ ...category, canApprove: false, canApproveEngagement: category.approver === 'PARTNER', scopes: [...category.scopes, scope(own, 1, category.category === 'MATERIALITY' ? { performanceMax: '65' } : {})] })) });
    await settle();
    expect(text()).toContain('Now 65 % (Gulf Trading, Audit 2026).');
    expect(host.querySelector<HTMLInputElement>('#setting-performanceMax')!.disabled).toBe(false);
    expect(host.querySelector('#setting-keepYears')).toBeNull();
    expect(text()).not.toContain('Export settings');
  });
});

describe('the settings file', () => {
  const current = decode(settingsView, view());
  it('holds the firm and its services, and brings back only what differs and what this person approves', () => {
    const file = exportSettings(current, new Date('2026-12-24T06:00:00Z'));
    expect(JSON.parse(file).sets).toEqual([{ category: 'MATERIALITY', scopeKey: 'FIRM', overrides: { performanceMax: '70' } }, { category: 'QUALITY', scopeKey: 'FIRM', overrides: { keepYears: '20' } }]);
    expect(importSettings(file, current)).toEqual({ changes: [], differences: [], skipped: [] });
    const other = JSON.parse(file);
    other.sets[1].overrides.keepYears = '15';
    other.sets.push({ category: 'SECURITY', scopeKey: 'FIRM', overrides: { staffSessionHours: '4' } }, { category: 'UNKNOWN', scopeKey: 'FIRM', overrides: {} });
    const result = importSettings(JSON.stringify(other), current);
    expect(result.changes).toEqual([{ category: 'QUALITY', serviceRoute: null, engagementId: null, version: 2, overrides: { keepYears: '15' } }]);
    expect(result.skipped).toEqual(['Sign-in and security: another person approves it.', 'UNKNOWN: this version does not know it.']);
    for (const wrong of ['', '{}', '[]', JSON.stringify({ ...other, format: 'something' }), JSON.stringify({ ...other, sets: [{ category: 'QUALITY', scopeKey: 'FIRM', overrides: { keepYears: 5 } }] })])
      expect(() => importSettings(wrong, current)).toThrow();
  });
  it('names where a value comes from, from narrow to wide', () => {
    const [materiality] = current.categories;
    expect(inForce(materiality, 'performanceMax', layersOf('SERVICE:FinancialStatementAudit', current))).toEqual({ value: '70', from: 'FIRM' });
    expect(inForce(current.categories[2], 'staffSessionHours', ['FIRM'])).toEqual({ value: '8', from: null });
  });
});

describe('the firm setup checklist', () => {
  const url = '/api/ui/settings/firm-setup';
  it('names each open item with the place to fill it in', async () => {
    const { http, host, text, settle } = open(FirmSetup);
    await settle(); http.expectOne(url).flush(setup); await settle();
    expect(text()).toContain('1 of 3 items are ready.');
    expect(text()).toContain('No audit report can be signed without one.');
    expect(host.querySelector('a')!.getAttribute('href')).toBe('/app/administration/users');
    expect(text()).toContain('Ready: Firm letterhead.');
  });
  it('says so when nothing is open', async () => {
    const { http, text, settle } = open(FirmSetup);
    await settle(); http.expectOne(url).flush({ items: [{ code: 'LETTERHEAD', done: true }] }); await settle();
    expect(text()).toContain('Everything the firm has to fill in is ready.');
  });
});
