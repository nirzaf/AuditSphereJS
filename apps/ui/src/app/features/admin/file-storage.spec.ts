import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../core/session';
import { FileStorage } from './file-storage';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, base = '/api/ui/administration/pbc-storage/commands/', hash = 'a'.repeat(64);
const plan = (action: string, candidateCount: number) => ({ action, firmId: id(91), storageProvider: 'graph', candidateCount, totalBytes: 0, sampleIds: [], reviewBasis: hash, observedAt: '2026-02-01T08:00:00.000Z' });
const state = (uploads: number, receipts: object[] = []) => ({ firmId: id(91), places: [{ provider: 'graph', files: 12, bytes: 3 * 1024 * 1024 }, { provider: 'local-s3', files: 2, bytes: 900 }],
  storageProvider: 'graph', backfill: plan('BACKFILL', 1), cleanup: plan('CLEANUP', uploads), recentReceipts: receipts });

it('shows where files are, promises no move, and ends unfinished uploads after a check', async () => {
  TestBed.configureTestingModule({ imports: [FileStorage], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(SessionService).current.set({ userId: id(90), firmId: id(91), generation: '0', staff: true });
  const f = TestBed.createComponent(FileStorage), http = TestBed.inject(HttpTestingController), host = f.nativeElement as HTMLElement, page = f.componentInstance;
  const list = (value: object) => { TestBed.tick(); http.expectOne(base + 'state').flush(value); f.detectChanges(); TestBed.tick(); f.detectChanges(); };
  const button = (name: string) => [...host.querySelectorAll('button')].find(row => row.textContent!.includes(name));
  f.detectChanges();
  list(state(3));
  expect(host.textContent).toContain('Microsoft SharePoint: 12 file versions, 3.0 MB');
  expect(host.querySelector('[role=alert]')!.textContent).toMatch(/2 file versions are\s+still in the local test storage.*AuditSphere does not move them/s);
  expect(button('End these uploads')).toBeUndefined();
  page.reason.set('Old uploads');
  const checking = page.check(), asked = http.expectOne(base + 'preview'), { requestId } = asked.request.body as { requestId: string };
  expect(asked.request.body).toEqual({ requestId, action: 'CLEANUP', reason: 'Old uploads' });
  const shown = { requestId, action: 'CLEANUP', reason: 'Old uploads', candidateCount: 3, totalBytes: 0, sampleIds: [], reviewBasis: hash, requestHash: 'b'.repeat(64), ready: true, observedAt: '2026-02-01T08:00:00.000Z' };
  asked.flush({ value: shown });
  await checking;
  f.detectChanges();
  expect(button('End these uploads')).toBeDefined();
  // An unknown outcome is retried with the same request.
  const first = page.end(), sent = http.expectOne(base + 'actions'), body = sent.request.body as object;
  expect(body).toEqual({ requestId, action: 'CLEANUP', reason: 'Old uploads', reviewBasis: hash, requestHash: 'b'.repeat(64), reviewed: true });
  sent.flush({}, { status: 503, statusText: 'Unknown' });
  await first;
  f.detectChanges();
  button('Retry the same request')!.click();
  const again = http.expectOne(base + 'actions');
  expect(again.request.body).toEqual(body);
  again.flush({ value: {} });
  await f.whenStable();
  list(state(0, [{ receiptId: id(7), requestId, action: 'CLEANUP', reason: 'Old uploads', reviewBasis: hash, requestHash: hash, candidateCount: 3, status: 'COMPLETED', actorId: id(90), actorName: 'Ada Admin', createdAt: '2026-02-01T08:00:00.000Z' }]));
  expect(host.textContent).toContain('There is nothing to clean up.');
  expect(host.textContent).toMatch(/Clean-up by Ada Admin, 3\. Done\. Old uploads/);
  http.verify();
});
