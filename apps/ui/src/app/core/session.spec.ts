import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SessionService } from './session';

describe('session invalidation', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }),
  );
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    TestBed.resetTestingModule();
  });
  const first = { userId: '00000000-0000-0000-0000-000000000001', firmId: '00000000-0000-0000-0000-000000000010', generation: '1', staff: true };
  it('keeps portal refresh and logout on the portal cookie paths', async () => {
    const original = location.href;
    try {
      history.replaceState(null, '', '/ui/portal/accounting/packages/' + first.userId);
      const session = TestBed.inject(SessionService), http = TestBed.inject(HttpTestingController);
      const read = session.refresh();
      http.expectOne('/api/ui/portal/session').flush({ ...first, staff: false });
      expect(await read).toBe(true);
      expect(session.current()?.staff).toBe(false);
      const logout = session.signOut();
      http.expectOne('/api/v1/portal/auth/logout').flush({ signedOut: true });
      await logout;
      expect(session.current()).toBeNull();
    } finally { history.replaceState(null, '', original); }
  });
  it('coalesces checks and keeps unchanged presentation state stable', async () => {
    const session = TestBed.inject(SessionService),
      http = TestBed.inject(HttpTestingController);
    const a = session.refresh(),
      b = session.refresh();
    http.expectOne('/api/ui/session').flush(first);
    expect(await a).toBe(true);
    expect(await b).toBe(true);
    const current = session.current();
    const c = session.refresh();
    http.expectOne('/api/ui/session').flush(first);
    await c;
    expect(session.current()).toBe(current);
  });
  it('invalidates prior user state and denies revoked sessions', async () => {
    const session = TestBed.inject(SessionService),
      http = TestBed.inject(HttpTestingController);
    let request = session.refresh();
    http.expectOne('/api/ui/session').flush(first);
    await request;
    request = session.refresh();
    http.expectOne('/api/ui/session').flush({ ...first, userId: '00000000-0000-0000-0000-000000000002' });
    await request;
    expect(session.invalidation()).toBe(1);
    request = session.refresh();
    http.expectOne('/api/ui/session').flush({}, { status: 401, statusText: 'Unauthorized' });
    await request;
    expect(session.current()).toBeNull();
    expect(session.invalidation()).toBe(2);
  });
  it('cannot refill state from a response started before invalidation', async () => {
    const session = TestBed.inject(SessionService),
      http = TestBed.inject(HttpTestingController);
    const request = session.refresh();
    session.clear();
    http.expectOne('/api/ui/session').flush(first);
    expect(await request).toBe(false);
    expect(session.current()).toBeNull();
  });
  it('starts every page over when the portal shows another engagement', async () => {
    const session = TestBed.inject(SessionService), http = TestBed.inject(HttpTestingController);
    const [older, newer] = ['0000000000a1', '0000000000a2'].map((end, index) => ({ id: '00000000-0000-0000-0000-' + end, clientName: 'Gulf Trading WLL',
      serviceRoute: 'FinancialStatementAudit', periodStart: `202${6 + index}-01-01`, periodEnd: `202${6 + index}-12-31` }));
    const answer = (value: object) => http.expectOne('/api/ui/session').flush({ ...first, staff: false, nativePortalAccount: true, ...value });
    let read = session.refresh();
    answer({ engagementId: newer.id, engagements: [newer, older] });
    expect(await read).toBe(true);
    expect(session.current()?.engagements).toEqual([newer, older]);
    read = session.refresh();
    answer({ engagementId: older.id, engagements: [newer, older] });
    await read;
    expect([session.current()?.engagementId, session.invalidation()]).toEqual([older.id, 1]);
    // One engagement less changes the list, not the page the client works on.
    read = session.refresh();
    answer({ engagementId: older.id, engagements: [older] });
    await read;
    expect([session.current()?.engagements, session.invalidation()]).toEqual([[older], 1]);
    // After the last release no engagement is left, and the client still sees the final documents.
    read = session.refresh();
    answer({ engagements: [] });
    expect(await read).toBe(true);
    expect([session.current()?.engagementId, session.current()?.engagements, session.invalidation()]).toEqual([undefined, [], 2]);
    for (const value of [{ engagementId: newer.id, engagements: [older] }, { engagementId: older.id, engagements: [] }, { engagementId: older.id, engagements: [{ ...older, periodEnd: 'soon' }] },
      { staff: true, engagementId: older.id, engagements: [older] }]) {
      read = session.refresh();
      answer(value);
      expect(await read).toBe(false);
      expect(session.current()).toBeNull();
    }
  });
  it('asks again after a check that started earlier', async () => {
    const session = TestBed.inject(SessionService), http = TestBed.inject(HttpTestingController);
    const earlier = session.refresh(), latest = session.recheck();
    http.expectOne('/api/ui/session').flush(first);
    await earlier;
    await Promise.resolve();
    http.expectOne('/api/ui/session').flush({ ...first, displayName: 'Alex Reviewer' });
    expect(await latest).toBe(true);
    expect(session.current()?.displayName).toBe('Alex Reviewer');
  });
  it('refreshes account presentation without changing authority and refuses malformed identity details', async () => {
    const session = TestBed.inject(SessionService), http = TestBed.inject(HttpTestingController);
    let read = session.refresh();
    http.expectOne('/api/ui/session').flush({ ...first, displayName: 'Alex Reviewer', email: 'alex@example.invalid', microsoftAccount: true });
    expect(await read).toBe(true);
    expect(session.current()?.displayName).toBe('Alex Reviewer');
    read = session.refresh();
    http.expectOne('/api/ui/session').flush({ ...first, displayName: 'Alex Updated', email: 'alex@example.invalid', microsoftAccount: true });
    expect(await read).toBe(true);
    expect(session.current()?.displayName).toBe('Alex Updated');
    expect(session.invalidation()).toBe(0);
    read = session.refresh();
    http.expectOne('/api/ui/session').flush({ ...first, displayName: { untrusted: 'name' } });
    expect(await read).toBe(false);
    expect(session.current()).toBeNull();
  });
});

describe('sign-out outcome', () => {
  afterEach(() => TestBed.resetTestingModule());
  it('clears immediately and blocks automatic identity restoration after an unknown outcome', async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const session = TestBed.inject(SessionService),
      http = TestBed.inject(HttpTestingController);
    const logout = session.signOut();
    expect(session.current()).toBeNull();
    http.expectOne('/api/ui/sign-out').flush({}, { status: 503, statusText: 'Unavailable' });
    await expect(logout).rejects.toBeTruthy();
    expect(await session.refresh()).toBe(false);
    http.expectNone('/api/ui/session');
    http.verify();
  });
});
