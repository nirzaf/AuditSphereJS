import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { decode } from '../../core/decode';
import { SessionService } from '../../core/session';
import { ArchiveLibrary, archiveLibrary } from './archive-library';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, url = '/api/ui/administration/microsoft365/archive-library';
const place = { siteUrl: 'https://firm.sharepoint.com/sites/Archive', siteId: 'site', driveId: 'drive', rootFolderId: 'root' };
const library = { id: id(1), revision: '3', ...place, savedAt: '2026-02-01T08:00:00.000Z', savedBy: 'Ada Admin' };
const empty = { connected: true, checkConfigured: true, library: null, check: null };

function open(answer: object) {
  TestBed.configureTestingModule({ imports: [ArchiveLibrary], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(SessionService).current.set({ userId: id(90), firmId: id(91), generation: '0', staff: true });
  const f = TestBed.createComponent(ArchiveLibrary), http = TestBed.inject(HttpTestingController), host = f.nativeElement as HTMLElement;
  let changes = 0; f.componentInstance.changed.subscribe(() => changes++);
  const show = (value: object) => { TestBed.tick(); http.expectOne({ url, method: 'GET' }).flush(value); f.detectChanges(); TestBed.tick(); f.detectChanges(); };
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent!.trim() === label);
  f.detectChanges();
  show(answer);
  return { f, http, host, show, button, changes: () => changes };
}

it('saves the first library only after the reviewed values are complete', async () => {
  const { f, http, host, show, button, changes } = open(empty), page = f.componentInstance;
  expect(host.textContent).toContain('No archive library is entered yet.');
  expect(host.querySelectorAll('label input')).toHaveLength(5);
  for (const [key, value] of Object.entries(place)) page.change(key as 'siteId', value);
  expect(page.ready()).toBe(false);
  page.reviewed.set(true); expect(page.ready()).toBe(true);
  // Another value needs another look.
  page.change('driveId', 'other'); expect(page.reviewed()).toBe(false);
  await page.save(); http.expectNone({ url: `${url}/save` });
  page.change('driveId', 'drive'); page.reviewed.set(true);
  const saving = page.save(), sent = http.expectOne({ url: `${url}/save`, method: 'POST' });
  expect(sent.request.body).toEqual({ expectedRevision: '0', ...place, reviewed: true });
  sent.flush({ value: id(1) }); await saving;
  show({ ...empty, library });
  expect(changes()).toBe(1);
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).toContain('The archive library is saved. Check it now.');
  expect(host.querySelector('dl')!.textContent).toMatch(/Archive.*site.*drive.*root.*Ada Admin.*Not checked yet/s);
  expect(button('Check the library')!.disabled).toBe(false);
  http.verify();
});

it('keeps a refused entry in the form and says why', async () => {
  const { f, http, host, button } = open({ ...empty, library }), page = f.componentInstance;
  button('Enter another library')!.click(); f.detectChanges();
  page.change('driveId', 'daily'); page.reviewed.set(true);
  const saving = page.save(), sent = http.expectOne({ url: `${url}/save`, method: 'POST' });
  expect(sent.request.body).toMatchObject({ expectedRevision: '3', driveId: 'daily' });
  sent.flush({ code: 'gate.blocked', message: 'This library is used for daily work now. Enter another one.' }, { status: 400, statusText: 'Bad Request' }); await saving; f.detectChanges();
  expect(host.textContent).toContain('This library is used for daily work now.');
  expect([page.values().driveId, page.reviewed()]).toEqual(['daily', false]);
  button('Cancel')!.click(); f.detectChanges();
  expect([host.querySelector('form'), page.values().driveId]).toEqual([null, 'drive']);
  http.verify();
});

it('checks the entered library and reads the stored result again, also after a refusal', async () => {
  const { f, http, host, show, button, changes } = open({ ...empty, library }), page = f.componentInstance;
  let checking = page.check(), sent = http.expectOne({ url: `${url}/check`, method: 'POST' });
  expect(sent.request.body).toEqual({ libraryId: id(1), reviewed: true });
  const refused = 'The library ID is not a library of this site.';
  sent.flush({ code: 'gate.blocked', message: refused }, { status: 400, statusText: 'Bad Request' }); await checking;
  show({ ...empty, library, check: { state: 'NOT_PASSED', at: '2026-02-02T08:00:00.000Z', by: 'Ada Admin', message: refused } });
  expect(host.querySelector('dl')!.textContent).toMatch(/Last check\s*Not passed, Ada Admin/);
  // The reason stands there once.
  expect(host.textContent!.split(refused)).toHaveLength(2);
  checking = page.check(); sent = http.expectOne({ url: `${url}/check`, method: 'POST' });
  sent.flush({ value: true }); await checking;
  show({ ...empty, library, check: { state: 'PASSED', at: '2026-02-02T09:00:00.000Z', by: 'Ada Admin', message: null } });
  expect(host.textContent).toContain('The check passed.');
  expect([changes(), button('Check the library')!.disabled]).toEqual([2, false]);
  http.verify();
});

it.each([[{ connected: false }, 'Microsoft 365 is not connected yet.'], [{ checkConfigured: false }, 'The check is not set up on the server yet.']])(
  'offers no check while %o', (patch, text) => {
    const { host, button, http } = open({ ...empty, library, ...patch });
    expect(host.textContent).toContain(text);
    expect(button('Check the library')!.disabled).toBe(true);
    http.verify();
  });

it('refuses an answer that is not exactly the stored record', () => {
  expect(() => decode(archiveLibrary, { ...empty, library: { ...library, revision: '0' } })).toThrow();
  expect(() => decode(archiveLibrary, { ...empty, check: { state: 'VERIFIED', at: '2026-02-02T09:00:00.000Z', by: 'A', message: null } })).toThrow();
});
