import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SessionService } from '../../core/session';
import { decodeNativePeriodSetup, NativeJournalDrafts, validDraftLines, validNativeJournalStatus, signedPostedMovement } from './native-journal-drafts';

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
  it('admits positive bounded native lifecycle revisions without inferring state from parity', () => {
    expect(validNativeJournalStatus('DRAFT', '1', false)).toBe(true);
    expect(validNativeJournalStatus('DRAFT', '2', true)).toBe(true);
    expect(validNativeJournalStatus('SUBMITTED', '2', false)).toBe(false);
    expect(validNativeJournalStatus('SUBMITTED', '4', true)).toBe(true);
    expect(validNativeJournalStatus('RETURNED', '5', true)).toBe(true);
    expect(validNativeJournalStatus('RETURNED', '4', true)).toBe(true);
    expect(validNativeJournalStatus('POSTED', '6', true)).toBe(false);
    expect(validNativeJournalStatus('SUBMITTED', '9223372036854775808', true)).toBe(false);
    expect(validNativeJournalStatus('RETURNED', '0', true)).toBe(false);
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
  it('lets only the exact author rework a returned journal and waits for matching revision and content', () => {
    TestBed.configureTestingModule({ imports: [NativeJournalDrafts], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionService).current.set({ userId: decision, firmId: profileId, generation: '1', staff: true });
    const fixture = TestBed.createComponent(NativeJournalDrafts);
    fixture.componentRef.setInput('clientId', client);
    fixture.componentRef.setInput('setup', { ...setup, canReview: false });
    fixture.detectChanges();
    const ui = fixture.componentInstance;
    const journalId = '55555555-5555-4555-8555-555555555555';
    const summary = { id: journalId, periodId: period.id, journalNumber: 'D1', description: 'Original', postingDate: '2026-06-01',
      currency: 'QAR', status: 'RETURNED', revision: '3', createdByUserId: decision };
    const lines = good.map((v, i) => ({ ...v, lineNumber: i + 1, accountId: i === 0 ? client : profileId, accountName: 'Synthetic account ' + i }));
    const detail = { ...summary, clientId: client, lines, decisions: [{ revision: '2', decision: 'RETURN', reason: 'Independent return',
      actorUserId: profileId, createdAt: '2026-06-02T00:00:00Z' }], nativeDraftOnly: false, nativeJournalReview: true, canDraft: true,
      canReview: false, canSubmit: false, canReturn: false, canEdit: false, canRework: true };
    ui.selectPeriod(period.id); ui.load();
    const list = http.expectOne(r => r.url === endpoint && r.method === 'GET');
    expect(list.request.params.has('status')).toBe(false);
    list.flush({ clientId: client, periodId: period.id, status: null, page: 0, pageSize: 25, totalJournals: 1,
      bookkeepingActive: true, nativeDraftOnly: false, nativeJournalReview: true, canDraft: true, canReview: false, journals: [summary] });
    ui.open(journalId);
    http.expectOne(endpoint + '/' + journalId).flush({ ...detail, createdByUserId: client });
    expect(ui.canReworkDraft()).toBe(false);
    ui.open(journalId);
    http.expectOne(endpoint + '/' + journalId).flush(detail);
    ui.beginEdit();
    expect(ui.lines()).toEqual(good);
    expect(ui.number).toBe('D1');
    ui.description = 'Retained rework';
    ui.save(); http.expectNone(r => r.method === 'POST');
    ui.reviewed.set(true); ui.save();
    const post = http.expectOne(endpoint + '/' + journalId + '/rework');
    expect(post.request.body).toEqual({ revision: '3', description: 'Retained rework', postingDate: '2026-06-01', lines: good, reviewed: true });
    post.flush({ id: journalId });
    const refresh = http.expectOne(endpoint + '/' + journalId);
    expect(ui.pendingEdit()).not.toBeNull();
    refresh.flush({ ...detail, description: 'Retained rework', revision: '4', status: 'DRAFT', canSubmit: true, canEdit: true, canRework: false });
    expect(ui.pendingEdit()).toBeNull();
    expect(ui.detail()?.journalNumber).toBe('D1');
    expect(ui.canEditDraft()).toBe(true);
    http.verify();
  });

  it('requires an explicit native posting marker and keeps the sign and six decimal places', () => {
    const basis = { ...setup, canReview: true, nativePosting: true, canReadLedger: true };
    expect(decodeNativePeriodSetup(basis, profileId, 'QAR', true)).toEqual(basis);
    expect(() => decodeNativePeriodSetup({ ...setup, canReadLedger: true }, profileId, 'QAR', true)).toThrow();
    expect(validNativeJournalStatus('POSTED', '6', true)).toBe(false);
    expect(validNativeJournalStatus('POSTED', '6', true, true)).toBe(true);
    expect(signedPostedMovement('22.345678', '0')).toBe('+22.345678');
    expect(signedPostedMovement('0.0', '22.345678')).toBe('-22.345678');
    expect(() => signedPostedMovement('22.345678', '1')).toThrow();
  });

});
