import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SessionService } from '../../core/session';
import { decodeNativePeriodSetup, NativeJournalDrafts, validDraftLines } from './native-journal-drafts';

const client = '11111111-1111-4111-8111-111111111111';
const profileId = '22222222-2222-4222-8222-222222222222';
const decision = '33333333-3333-4333-8333-333333333333';
const period = { id: '44444444-4444-4444-8444-444444444444', code: 'FY-2026', start: '2026-01-01', end: '2026-12-31',
  basis: 'STATUTORY', currency: 'QAR', status: 'DRAFT' as const, revision: '1' as const };
const setup = { canCreate: false, profileId, acceptanceDecisionId: decision, periods: [period], canDraft: true };
const good = [{ accountCode: '510', description: '', debit: '12.345678', credit: '0' },
  { accountCode: '410', description: '', debit: '0', credit: '12.345678' }];
const endpoint = '/api/ui/accounting/clients/' + client + '/operational-journals';

describe('Native bookkeeping draft scope', () => {
  it('accepts only scoped immutable draft periods and never rounds line arithmetic', () => {
    expect(decodeNativePeriodSetup(setup, profileId, 'QAR', true)).toEqual(setup);
    expect(() => decodeNativePeriodSetup(setup, client, 'QAR', true)).toThrow();
    expect(() => decodeNativePeriodSetup(setup, profileId, 'QAR', false)).toThrow();
    expect(() => decodeNativePeriodSetup({ ...setup, periods: [{ ...period, status: 'ACTIVE' }] }, profileId, 'QAR', true)).toThrow();
    expect(() => decodeNativePeriodSetup({ ...setup, acceptanceDecisionId: null }, profileId, 'QAR', true)).toThrow();
    expect(validDraftLines(good)).toBe(true);
    expect(validDraftLines([{ ...good[0], debit: '12.345677' }, good[1]])).toBe(false);
    expect(validDraftLines([{ ...good[0], credit: '0.000001' }, good[1]])).toBe(false);
  });
  it('requires explicit review, the exact current mandate, and no replay after ambiguity', () => {
    TestBed.configureTestingModule({ imports: [NativeJournalDrafts], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionService).current.set({ userId: decision, firmId: profileId, generation: '1', staff: true });
    const fixture = TestBed.createComponent(NativeJournalDrafts);
    fixture.componentRef.setInput('clientId', client); fixture.componentRef.setInput('setup', setup); fixture.detectChanges();
    const ui = fixture.componentInstance;
    expect(ui.periodId()).toBe('');
    ui.selectPeriod(period.id);
    ui.number = 'D1'; ui.description = 'Synthetic instructions'; ui.postingDate = '2026-06-01'; ui.lines.set(good);
    ui.save(); http.expectNone(endpoint);
    ui.load();
    http.expectOne(r => r.url === endpoint && r.method === 'GET').flush({ clientId: client, periodId: period.id,
      status: 'DRAFT', page: 0, pageSize: 25, totalJournals: 0, bookkeepingActive: true, nativeDraftOnly: true, canDraft: true, journals: [] });
    ui.reviewed.set(true); ui.save();
    const post = http.expectOne(endpoint);
    expect(post.request.body).toEqual({ periodId: period.id, journalNumber: 'D1', description: 'Synthetic instructions',
      postingDate: '2026-06-01', reviewed: true, acceptanceDecisionId: decision, lines: good });
    post.flush({});
    expect(ui.unknown()).toBe(true);
    ui.reviewed.set(true); ui.save(); http.expectNone(endpoint);
    expect(ui.detail()).toBeNull();
    http.verify();
  });
});
