import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../core/session';
import { ArchiveLibrary } from './archive-library';
import { SecondArchive } from './second-archive';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, url = '/api/ui/records/archive-copy-targets', own = '/api/ui/administration/microsoft365/archive-library';
const library = { id: id(1), displayUrl: 'https://firm.example/sites/archive', tenantId: id(2), siteId: 'site', driveId: 'drive', rootFolderId: 'root', activatedAt: '2026-02-01T08:00:00.000Z', blocker: null as string | null };
const data = { resources: [library], groups: [{ groupObjectId: id(3), tenantId: id(2), displayName: 'Archive readers' }, { groupObjectId: id(4), tenantId: id(9), displayName: 'Group of another tenant' }],
  clients: [{ id: id(5), name: 'Gulf Trading' }], targets: [] as object[] };

function open(answer: object) {
  TestBed.configureTestingModule({ imports: [SecondArchive], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(SessionService).current.set({ userId: id(90), firmId: id(91), generation: '0', staff: true });
  const f = TestBed.createComponent(SecondArchive), http = TestBed.inject(HttpTestingController), host = f.nativeElement as HTMLElement;
  const entered = () => { http.expectOne({ url: own, method: 'GET' }).flush({ connected: true, checkConfigured: true, library: null, check: null }); };
  const list = (value: object) => { TestBed.tick(); http.expectOne({ url, method: 'GET' }).flush(value); f.detectChanges(); TestBed.tick(); f.detectChanges(); };
  f.detectChanges(); TestBed.tick();
  entered();
  list(answer);
  return { f, http, host, list, entered };
}

it('saves the reviewed library and staff group of a client and shows it in the list', async () => {
  const { f, http, host, list } = open(data), page = f.componentInstance;
  expect(host.textContent).toContain('It does not upload them.');
  page.client.set(id(5)); page.library.set(id(1)); page.group.set(id(3));
  expect(page.groups().map(row => row.displayName)).toEqual(['Archive readers']);
  expect(page.ready()).toBe(false);
  page.reviewed.set(true);
  expect(page.ready()).toBe(true);
  // Another choice needs another look.
  page.client.set(''); expect(page.reviewed()).toBe(false);
  page.client.set(id(5)); page.reviewed.set(true);
  const saving = page.choose(), sent = http.expectOne({ url, method: 'POST' });
  expect(sent.request.body).toEqual({ clientId: id(5), tenantId: id(2), siteId: 'site', driveId: 'drive', libraryRootItemId: 'root', staffGroupId: id(3), reviewed: true });
  sent.flush({ value: {} });
  await saving;
  list({ ...data, targets: [{ clientId: id(5), revision: 1, displayUrl: library.displayUrl, staffGroupId: id(3), chosenBy: 'Ada Admin', chosenAt: '2026-02-02T08:00:00.000Z', blocker: null }] });
  expect(host.querySelector('tbody')!.textContent).toMatch(/Gulf Trading.*Archive readers.*Ada Admin.*Ready/s);
  http.verify();
});

it('offers no form when no library can be used and says why', () => {
  const { http, host } = open({ ...data, resources: [{ ...library, blocker: 'This library is used for daily work now.' }] });
  expect(host.querySelector('#archive-library')).toBeNull();
  expect(host.textContent).toContain('cannot be chosen now. This library is used for daily work now.');
  http.verify();
});

it('reads the choices again after the archive library changed, and both parts on refresh', () => {
  const { f, http, host, list, entered } = open({ ...data, resources: [] });
  expect(host.textContent).toContain('No archive library passed a check yet.');
  f.debugElement.query(By.directive(ArchiveLibrary)).triggerEventHandler('changed');
  list(data);
  expect(host.querySelector('#archive-library')).not.toBeNull();
  f.componentInstance.refresh();
  entered();
  list(data);
  http.verify();
});
