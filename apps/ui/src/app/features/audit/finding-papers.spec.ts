import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { SessionService } from '../../core/session';
import { FindingPapers } from './finding-papers';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

it('names the version of a working paper behind a finding and says when the paper changed later', async () => {
  TestBed.configureTestingModule({ imports: [FindingPapers], providers: [provideHttpClient(), provideHttpClientTesting()] });
  TestBed.inject(SessionService).current.set({ userId: id(90), firmId: id(91), generation: '0', staff: true });
  const f = TestBed.createComponent(FindingPapers), http = TestBed.inject(HttpTestingController), host = f.nativeElement as HTMLElement, url = `/api/ui/findings/${id(1)}/papers`;
  f.componentRef.setInput('findingId', id(1));
  const list = (papers: object[], available: object[]) => { TestBed.tick(); http.expectOne(url).flush({ findingId: id(1), engagementId: id(2), canLink: true, papers, available }); f.detectChanges(); TestBed.tick(); f.detectChanges(); };
  f.detectChanges();
  list([], [{ procedureCode: 'WF-01-01', title: 'Payments', revision: 3 }]);
  expect(host.textContent).toContain('No working paper is named yet.');
  f.componentInstance.chosen.set('WF-01-01');
  f.detectChanges();
  const adding = f.componentInstance.add(), sent = http.expectOne({ url, method: 'POST' });
  expect(sent.request.body).toEqual({ procedureCode: 'WF-01-01', revision: 3, reviewed: true });
  sent.flush({ value: {} });
  await adding;
  list([{ procedureCode: 'WF-01-01', title: 'Payments', revision: 3, currentRevision: 5, linkedBy: 'Sam Senior', linkedAt: '2026-02-01T08:00:00.000Z' }], []);
  expect(host.textContent).toMatch(/version 3, added by Sam Senior\.\s+The paper is now at version 5\./);
  expect(host.querySelector('select')).toBeNull();
  http.verify();
});
