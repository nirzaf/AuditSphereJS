import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { SessionService } from '../../core/session';
import { SpecialistPreparation } from './specialist-preparation';

it('shows the requested period and area when options arrive after navigation', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const periodId = '22222222-2222-4222-8222-222222222222';
  const root = '/api/ui/engagements/' + id + '/specialist-preparation';
  TestBed.configureTestingModule({
    imports: [SpecialistPreparation],
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), {
      provide: ActivatedRoute,
      useValue: { paramMap: of(convertToParamMap({ id })), snapshot: { queryParamMap: convertToParamMap({ periodId, area: 'TAX' }) } },
    }],
  });
  TestBed.inject(SessionService).current.set({ userId: id, firmId: id, generation: '1', staff: true });
  const fixture = TestBed.createComponent(SpecialistPreparation);
  const http = TestBed.inject(HttpTestingController);
  fixture.detectChanges();
  TestBed.tick();
  const period = { id: periodId, code: '2025', startDate: '2025-01-01', endDate: '2025-12-31', currency: 'QAR',
    status: 'DRAFT', revision: 1, canPrepare: true, blockers: [] };
  http.expectOne(root).flush({ engagementId: id, clientId: id, clientName: 'Client', engagementName: 'Audit',
    periods: [{ ...period, id, code: '2026', startDate: '2026-01-01', endDate: '2026-12-31' }, period], schedules: [] });
  await fixture.whenStable();
  TestBed.tick();
  http.expectOne(root + '/state?periodId=' + periodId + '&area=TAX').flush({
    engagementId: id, clientId: id, periodId, periodCode: '2025', currency: 'QAR', inputGeneration: 1, area: 'TAX',
    currentScheduleId: null, nextRevision: 1, reviewBasis: 'a'.repeat(64), canPrepare: true, blockers: [],
  });
  await fixture.whenStable();
  const selectors = (fixture.nativeElement as HTMLElement).querySelectorAll('select');
  expect(selectors[0].value).toBe(periodId);
  expect(selectors[1].value).toBe('TAX');
  http.verify();
});
