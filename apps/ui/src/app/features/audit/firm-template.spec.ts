import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { FirmTemplate } from './firm-template';

const id = '11111111-1111-4111-8111-111111111111';
const rowId = '22222222-2222-4222-8222-222222222222';
const root = '/api/ui/audit/library';
const policy = { id, reference: 'Synthetic', sourceHash: 'a'.repeat(64), contentDigest: 'b'.repeat(64),
  effectiveFrom: '2026-01-01T00:00:00Z', validUntil: '2027-01-01T00:00:00Z', programCode: 'NATIVE-INDEPENDENT-TEST' };
const selectedVersion = { ...policy, programVersionId: id, version: 'v1', status: 'PUBLISHED', procedureCount: 1,
  sectionCount: 1, createdByUserId: id, approvedByUserId: rowId, publicationReviewReference: 'Independent review',
  createdAt: '2026-02-01T00:00:00Z', approvedAt: '2026-02-02T00:00:00Z' };
const summary = { nativeIndependentCatalogueOnly: true, policy, canPrepare: false, canPublish: false, canPublishSelected: false,
  selectedVersion, versions: [selectedVersion], sections: [{ sectionNumber: 1, sectionTitle: 'Permits', procedureCount: 1, assertions: [] }] };

async function load(contentDigest = policy.contentDigest) {
  TestBed.configureTestingModule({ imports: [FirmTemplate], providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(SessionService).current.set({ userId: id, firmId: rowId, generation: '1', staff: true });
  const http = TestBed.inject(HttpTestingController);
  const f = TestBed.createComponent(FirmTemplate);
  const host = f.nativeElement as HTMLElement;
  f.componentRef.setInput('engagementId', id);
  f.componentRef.setInput('adoptionId', rowId);
  f.componentRef.setInput('procedureCount', 165);
  f.componentRef.setInput('areas', [{ code: 'WF-01', title: 'Planning' }]);
  f.detectChanges();
  http.expectOne(root).flush(summary);
  f.detectChanges();
  await f.whenStable();
  const version = host.querySelector('select')!;
  version.value = 'v1';
  version.dispatchEvent(new Event('change'));
  f.detectChanges();
  http.expectOne(root + '?version=v1').flush(summary);
  f.detectChanges();
  http.expectOne(root + '/' + id + '/sections/1?page=1').flush({
    nativeIndependentCatalogueOnly: true, policy: { ...policy, contentDigest }, programVersionId: id,
    sectionTitle: 'Permits', sectionNumber: 1, page: 1, pageSize: 100, totalCount: 1,
    items: [{ procedureId: rowId, sourceProcedureId: 'LOCAL-1', sectionNumber: 1, sectionTitle: 'Permits',
      ordinal: 1, sourceWording: 'Protected guidance', applicabilityCondition: null, expectedEvidence: null }],
  });
  f.detectChanges();
  await f.whenStable();
  return { f, host, http };
}

it('does not display a page from another publication digest', async () => {
  const { host, http } = await load('c'.repeat(64));
  expect(host.textContent).toContain('does not match');
  expect(host.textContent).not.toContain('Protected guidance');
  expect(host.querySelector('textarea')).toBeNull();
  http.verify();
});

it('requires renewed review after edits and blocks another write after an inconsistent receipt', async () => {
  const { f, host, http } = await load();
  const fields = host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('select, input, textarea');
  const change = (index: number, value: string) => {
    const element = fields[index]!;
    element.value = value;
    element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input'));
    f.detectChanges();
  };
  change(1, 'WF-01');
  change(2, 'PLANNING_APPROVAL');
  change(3, 'Compliance');
  change(4, 'Review the licence');
  change(5, 'Local permits are required');
  const apply = Array.from(host.querySelectorAll('button')).find(b => b.textContent.includes('Apply complete'))!;
  const review = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  await f.whenStable();
  f.detectChanges();
  expect(review.disabled, Array.from(fields, x => x.value).join(' ')).toBe(false);
  review.click();
  await f.whenStable();
  f.detectChanges();
  expect(apply.disabled).toBe(false);
  change(4, 'Review the branch licence');
  expect(apply.disabled).toBe(true);
  await f.whenStable();
  review.click();
  f.detectChanges();
  apply.click();
  const request = http.expectOne('/api/ui/engagements/' + id + '/workprogram/adopt');
  expect(JSON.stringify(request.request.body)).not.toContain('Protected guidance');
  request.flush({ adoptionId: rowId, versionId: id, digest: policy.contentDigest, addedCount: 2, firstCode: 'ADHOC-FT-166' });
  await f.whenStable();
  f.detectChanges();
  expect(apply.disabled).toBe(true);
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  http.verify();
});
