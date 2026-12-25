import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../core/session';
import { ProcedureReviews } from './procedure-reviews';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number) => ({ engagementId: id(1), engagementName: 'Audit 2026', clientName: 'Gulf Trading', procedureCode: `WF-01-${n}`, title: 'Agree the bank balance', revision: 2, submittedBy: 'Sam Senior', submittedAt: '2026-02-01T08:00:00.000Z' });

it('lists the working papers waiting for a reviewer with their number and turns the pages', () => {
  TestBed.configureTestingModule({ imports: [ProcedureReviews], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(SessionService).current.set({ userId: id(90), firmId: id(91), generation: '0', staff: true });
  const f = TestBed.createComponent(ProcedureReviews), http = TestBed.inject(HttpTestingController), host = f.nativeElement as HTMLElement;
  const answer = (page: number, items: object[], totalCount = 26) => { TestBed.tick(); http.expectOne(`/api/ui/work/procedure-reviews?page=${page}`).flush({ page, pageSize: 25, totalCount, items }); f.detectChanges(); TestBed.tick(); f.detectChanges(); };
  f.detectChanges();
  answer(1, Array.from({ length: 25 }, (_, i) => row(i + 10)));
  expect(host.querySelector('h2')!.textContent).toContain('(26)');
  expect(host.querySelectorAll('li')).toHaveLength(25);
  expect(host.querySelector('a')!.getAttribute('href')).toBe(`/app/engagements/${id(1)}/audit-plan?workprogram=open`);
  const button = (name: string) => [...host.querySelectorAll('button')].find(item => item.textContent!.includes(name))!;
  expect(button('Previous page').disabled).toBe(true);
  button('Next page').click();
  answer(2, [row(35)]);
  expect(host.querySelectorAll('li')).toHaveLength(1);
  expect(button('Next page').disabled).toBe(true);
  // Nothing waits: the section is not there at all.
  f.componentInstance.state.reload();
  answer(2, [], 0);
  expect(host.querySelector('section')).toBeNull();
  http.verify();
});
