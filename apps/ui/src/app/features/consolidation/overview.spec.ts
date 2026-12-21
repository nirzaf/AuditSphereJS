import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { PendingTasks } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionService } from '../../core/session';
import { ConsolidationOverview, decodeConsolidation, displayUtcInstant, resolveCorrectionContext } from './overview';

const groupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const actorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const firmId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const groupsUrl = '/api/ui/consolidation';
const optionsUrl = `${groupsUrl}/groups/${groupId}/scope-options`;
const scopeId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const componentId = '12121212-1212-4212-8212-121212121212';
const otherGroupId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const createdGroup = { id: groupId, code: 'HOLDCO-01', name: 'Holding Company Group', scopes: [], accessMode: null };
const correctionScope = {
  id: scopeId, groupName: createdGroup.name, version: 3, method: 'FULLY_OWNED_SAME_CURRENCY', currency: 'QAR',
  ownershipEdges: 1, groupedMatches: 0, outsideReviews: 0, openMatchCount: 0, componentCount: 1,
  approvedComponentCount: 1, externalPackCount: 0, approvedExternalPackCount: 0, advancedScheduleCount: 0,
  approvedAdvancedScheduleCount: 0, advancedExecutionCount: 0, approvedAdvancedExecutionCount: 0,
  advancedScheduleStatus: 'NONE', advancedScheduleGuidance: '', rateSetStatus: 'NOT_REQUIRED',
  translationPolicyStatus: 'NOT_REQUIRED', eliminationJournalCount: 0, approvedEliminationJournalCount: 0,
  status: 'APPROVED', runStatus: 'APPROVED', isAdvanced: false, report: null,
};
const scopeOptions = {
  groupId, groupCode: 'HOLDCO-01', groupName: 'Holding Company Group', groupRevision: 7, canCreateScope: true,
  periods: [{ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', clientName: 'Operating Company', code: 'FY2026',
    startDate: '2026-01-01', endDate: '2026-12-31', basis: 'ANNUAL', currency: 'QAR', status: 'CLOSED' }],
  currencies: ['QAR'],
  methods: [
    { code: 'FULLY_OWNED_SAME_CURRENCY', label: 'Fully owned · same currency', enabled: true, guidance: 'Same currency.' },
    { code: 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1', label: 'Foreign operation', enabled: false, guidance: 'Approved FX policy required.' },
  ],
  approvedRateSets: [], approvedTranslationPolicies: [], approvedPriorScopes: [], existingScopes: [],
  guidance: 'Options are limited to the authorized group.'
};
const correctionSourceOption = {
  id: scopeId, periodId: scopeOptions.periods[0].id, reportingCurrency: 'QAR',
  method: 'FULLY_OWNED_SAME_CURRENCY', openingBasis: 'INITIAL_CONSOLIDATION',
  exchangeRateSetVersionId: null, translationPolicyVersionId: null, translationRateDate: null,
  translationRateType: '', priorScopeVersionId: null, groupRevision: 7, status: 'APPROVED',
  supersedesScopeVersionId: null, supersedesComponentId: null,
};

function overview(groups: object[] = [], canCreateGroup = true) { return { canCreateGroup, groups }; }
function membership() {
  return { groupId, groupCode: 'HOLDCO-01', groupName: 'Holding Company Group', groupRevision: 1, page: 0, pageSize: 25,
    total: 0, members: [], eligibleClients: [], canAddMember: true };
}

describe('consolidation report timestamps', () => {
  it('shows the approval instant in UTC with an explicit timezone label', () => {
    expect(displayUtcInstant('2026-10-07T10:00:00Z')).toBe('2026-10-07 10:00 UTC');
    expect(displayUtcInstant('2026-10-07T13:00:00+03:00')).toBe('2026-10-07 10:00 UTC');
    expect(displayUtcInstant(null)).toBe('');
  });
});

describe('accounting group creation', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      imports: [ConsolidationOverview],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    TestBed.inject(SessionService).current.set({ userId: actorId, firmId, generation: '1', staff: true });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try { http.verify({ ignoreCancelled: true }); }
    finally { TestBed.resetTestingModule(); sessionStorage.clear(); vi.restoreAllMocks(); }
  });

  function open(initial = overview()) {
    const fixture = TestBed.createComponent(ConsolidationOverview);
    fixture.detectChanges();
    http.expectOne(groupsUrl).flush(initial);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance };
  }

  it('exposes oversight perimeter reading without offering scope creation, while preserving existing group creation authority', () => {
    // Rendering the authorized response should not wait for unrelated Angular work.
    const finishUnrelatedWork = TestBed.inject(PendingTasks).add();
    try {
      const { fixture } = open(overview([{ ...createdGroup, accessMode: 'READ_ONLY' }], true));
      expect(fixture.nativeElement.textContent).toContain('Read-only — Administrator oversight');
      expect(fixture.nativeElement.textContent).toContain('View legal-entity perimeter');
      expect(fixture.nativeElement.querySelector('#create-scope-heading')).toBeNull();
      expect(fixture.nativeElement.querySelector('#create-group-heading')).not.toBeNull();
      http.expectNone(optionsUrl);
      http.expectNone({ method: 'POST', url: groupsUrl });
    } finally {
      finishUnrelatedWork();
    }
  });

  it('posts the exact group intent, refreshes permitted groups and navigates to its perimeter', async () => {
    const { fixture, component } = open();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.groupCode = ' HOLDCO-01 ';
    component.groupName = ' Holding Company Group ';

    const creating = component.createGroup();
    const post = http.expectOne(groupsUrl + '/groups');
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({ code: 'HOLDCO-01', name: 'Holding Company Group' });
    post.flush({ value: groupId });
    await creating;
    expect(navigate).toHaveBeenCalledWith([], { fragment: `group-${groupId}` });
    http.expectOne(groupsUrl).flush(overview([createdGroup]));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('HOLDCO-01');
    const members = http.expectOne(request => request.urlWithParams === `/api/ui/consolidation/groups/${groupId}/members?page=0&pageSize=25`);
    members.flush(membership());
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Holding Company Group');
  });

  it('reconciles an unknown create only from an exact permitted group and never resends', async () => {
    const { fixture, component } = open();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.groupCode = 'HOLDCO-01';
    component.groupName = 'Holding Company Group';

    const creating = component.createGroup();
    http.expectOne(request => request.method === 'POST' && request.url === groupsUrl + '/groups')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    await creating;
    expect(component.createCommand.uncertain()).toBe(true);

    const recovering = component.recoverGroup();
    http.expectOne(request => request.method === 'GET' && request.url === groupsUrl).flush(overview([createdGroup]));
    await recovering;
    http.expectOne(groupsUrl).flush(overview([createdGroup]));
    http.expectNone(request => request.method === 'POST' && request.url === groupsUrl + '/groups');
    expect(component.createCommand.uncertain()).toBe(false);
    expect(navigate).toHaveBeenCalledWith([], { fragment: `group-${groupId}` });
    fixture.detectChanges();
    http.expectOne(request => request.urlWithParams === `/api/ui/consolidation/groups/${groupId}/members?page=0&pageSize=25`)
      .flush(membership());
  });

  it('rejects an overview that omits explicit creation authority or the permitted group list', () => {
    expect(() => decodeConsolidation({ groups: [] }, 'overview')).toThrow();
    expect(() => decodeConsolidation({ canCreateGroup: 'true', groups: [] }, 'overview')).toThrow();
    expect(() => decodeConsolidation(overview([{ ...createdGroup, id: 'invalid' }]), 'overview')).toThrow();
  });

  it('binds a roll-forward to the selected period, currency, method and approved hash', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    const periodId = scopeOptions.periods[0].id;
    const prior = { id: scopeId, nextPeriodId: periodId, periodId: groupId, periodCode: 'FY2025', version: 1,
      method: 'FULLY_OWNED_SAME_CURRENCY', currency: 'QAR', approvedRun: 'a'.repeat(64) };
    http.expectOne(optionsUrl).flush({ ...scopeOptions, approvedPriorScopes: [prior, { ...prior, id: groupId, nextPeriodId: scopeId }] });
    fixture.detectChanges();
    component.scopePeriodId = periodId;
    component.scopeMethod = prior.method;
    component.scopeCurrency = prior.currency;
    component.scopeBasis = 'PRIOR';
    component.scopePriorId = groupId;
    await component.createScope();
    http.expectNone(groupsUrl + '/scopes');
    component.scopePriorId = prior.id;
    const creating = component.createScope();
    const post = http.expectOne(groupsUrl + '/scopes');
    expect(post.request.body).toMatchObject({ openingBasis: 'APPROVED_PRIOR_SCOPE',
      priorScopeVersionId: prior.id, expectedOpeningRunHash: prior.approvedRun });
    post.flush({ value: periodId });
    await creating;
  });

  it('clears stale openings across pages, retries the same page and resets paging on group change', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    const periodId = scopeOptions.periods[0].id;
    const prior = { id: scopeId, nextPeriodId: periodId, periodId: groupId, periodCode: 'FY2025', version: 1,
      method: 'FULLY_OWNED_SAME_CURRENCY', currency: 'QAR', approvedRun: 'a'.repeat(64) };
    http.expectOne(optionsUrl).flush({ ...scopeOptions, approvedPriorScopes: [prior], priorPage: 1, hasMorePriorScopes: true });
    component.scopePeriodId = periodId;
    component.scopeMethod = prior.method;
    component.scopeCurrency = prior.currency;
    component.scopeBasis = 'PRIOR';
    component.scopePriorId = prior.id;
    component.changePriorPage(2);
    expect(component.scopePriorId).toBe('');
    expect(component.currentOptions()).toBeNull();
    fixture.detectChanges();
    http.expectOne(optionsUrl + '?priorPage=2').flush({}, { status: 503, statusText: 'Unavailable' });
    fixture.detectChanges();
    expect(component.scopeOptions.error()).toBeTruthy();
    component.scopeOptions.reload();
    http.expectOne(optionsUrl + '?priorPage=2').flush({ ...scopeOptions, priorPage: 2, hasMorePriorScopes: false });
    fixture.detectChanges();
    expect(component.currentOptions()?.priorPage).toBe(2);
    expect(component.scopeBasis).toBe('PRIOR');
    component.scopePriorId = prior.id;
    await component.createScope();
    http.expectNone(groupsUrl + '/scopes');
    component.selectScopeGroup('');
    fixture.detectChanges();
    expect(component.priorPage()).toBe(1);
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    http.expectOne(optionsUrl).flush(scopeOptions);
    expect(component.currentOptions()?.groupId).toBe(groupId);
  });

  it('resets dependent selections and opening pages when browsing reporting periods', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    http.expectOne(optionsUrl).flush({ ...scopeOptions, periodPage: 1, hasMorePeriods: true, hasMorePriorScopes: true });
    component.changePriorPage(2);
    fixture.detectChanges();
    http.expectOne(optionsUrl + '?priorPage=2').flush({ ...scopeOptions, priorPage: 2, hasMorePeriods: true });
    component.scopePeriodId = scopeOptions.periods[0].id;
    component.scopeCurrency = 'QAR';
    component.scopeBasis = 'PRIOR';
    component.scopePriorId = scopeId;
    component.scopePolicyId = actorId;
    component.changePeriodPage(2);
    expect(component.currentOptions()).toBeNull();
    expect(component.priorPage()).toBe(1);
    expect(component.scopeBasis).toBe('PRIOR');
    expect([component.scopePeriodId, component.scopeCurrency, component.scopePriorId, component.scopePolicyId])
      .toEqual(['', '', '', '']);
    fixture.detectChanges();
    http.expectOne(optionsUrl + '?periodPage=2').flush({ ...scopeOptions, periodPage: 2, periods: [] });
    fixture.detectChanges();
    expect(component.currentOptions()?.periods).toEqual([]);
    await component.createScope();
    http.expectNone(groupsUrl + '/scopes');
    component.selectScopeGroup('');
    expect(component.periodPage()).toBe(1);
  });

  it('pages policies and rate sets independently and rejects stale translation selections', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    const first = { ...scopeOptions, policyPage: 1, rateSetPage: 1, hasMorePolicies: true, hasMoreRateSets: true };
    http.expectOne(optionsUrl).flush(first);
    component.scopePeriodId = scopeOptions.periods[0].id;
    component.scopeMethod = component.foreignMethod;
    component.scopeCurrency = 'USD';
    component.scopePolicyId = actorId;
    component.scopeRateSetId = firmId;
    component.scopeRateType = 'CLOSING';
    component.scopeBasis = 'PRIOR';
    component.scopePriorId = scopeId;
    component.changeRateSetPage(2);
    expect(component.currentOptions()).toBeNull();
    expect(component.scopeRateSetId).toBe('');
    expect([component.scopePolicyId, component.scopePriorId]).toEqual([actorId, scopeId]);
    fixture.detectChanges();
    http.expectOne(optionsUrl + '?rateSetPage=2').flush({ ...first, rateSetPage: 2, hasMoreRateSets: false });
    component.scopeRateSetId = otherGroupId;
    component.changePolicyPage(2);
    expect(component.currentOptions()).toBeNull();
    expect([component.scopePolicyId, component.scopePriorId, component.scopeCurrency, component.scopeRateType])
      .toEqual(['', '', '', '']);
    expect(component.scopeRateSetId).toBe(otherGroupId);
    expect(component.scopeBasis).toBe('PRIOR');
    expect(component.scopePeriodId).toBe(scopeOptions.periods[0].id);
    fixture.detectChanges();
    http.expectOne(optionsUrl + '?policyPage=2&rateSetPage=2').flush(first);
    expect(component.currentOptions()).toBeNull();
    await component.createScope();
    http.expectNone(groupsUrl + '/scopes');
    component.selectScopeGroup('');
    expect([component.rateSetPage(), component.policyPage()]).toEqual([1, 1]);
  });

  it('matches a translated opening by approved policy identity even for the same currency pair', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    const method = component.foreignMethod;
    const policy = { id: actorId, code: 'USD', functionalCurrency: 'QAR', presentationCurrency: 'USD',
      closingRateType: 'CLOSING', averageRateType: 'AVERAGE', historicalRateType: 'HISTORICAL' };
    const prior = { id: scopeId, nextPeriodId: scopeOptions.periods[0].id, periodId: groupId, periodCode: 'FY2025',
      version: 1, method, currency: 'USD', approvedRun: 'a'.repeat(64) };
    http.expectOne(optionsUrl).flush({ ...scopeOptions, methods: [{ code: method, label: 'Foreign', enabled: true, guidance: 'Approved' }],
      approvedTranslationPolicies: [policy, { ...policy, id: otherGroupId, code: 'ALTERNATE' }],
      approvedRateSets: [{ id: firmId, code: 'BANK', version: 1, effectiveFrom: null, effectiveTo: null }],
      approvedPriorScopes: [{ ...prior, translationPolicyVersionId: actorId },
        { ...prior, id: componentId, translationPolicyVersionId: otherGroupId }, { ...prior, id: groupId }] });
    fixture.detectChanges();
    const options = component.scopeOptions.data()!;
    component.scopePeriodId = prior.nextPeriodId;
    component.scopeMethod = method;
    component.scopeCurrency = 'USD';
    component.scopeBasis = 'PRIOR';
    component.scopePriorId = scopeId;
    component.scopeRateSetId = firmId;
    component.scopeRateDate = '2026-12-31';
    component.scopeRateType = 'CLOSING';
    expect(component.priorOptions(options)).toEqual([]);
    component.scopePolicyId = actorId;
    expect(component.priorOptions(options).map(p => p.id)).toEqual([scopeId]);
    component.scopePolicyId = otherGroupId;
    expect(component.priorOptions(options).map(p => p.id)).toEqual([componentId]);
    await component.createScope();
    http.expectNone(request => request.method === 'POST');
    expect(component.scopeValidation()).toContain('policy');
    component.scopePolicyId = actorId;
    vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const creating = component.createScope();
    const post = http.expectOne(groupsUrl + '/scopes');
    expect(post.request.body).toMatchObject({ translationPolicyVersionId: actorId,
      priorScopeVersionId: scopeId, expectedOpeningRunHash: prior.approvedRun });
    post.flush({ value: prior.nextPeriodId });
    await creating;
  });

  it('loads authorized options and posts explicit nullable pins before navigating to the new scope workspace', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    http.expectOne(optionsUrl).flush(scopeOptions);
    fixture.detectChanges();
    const periodId = scopeOptions.periods[0].id;
    component.scopePeriodId = periodId;
    component.scopeMethod = 'FULLY_OWNED_SAME_CURRENCY';
    component.scopeCurrency = 'QAR';

    const creating = component.createScope();
    const post = http.expectOne(groupsUrl + '/scopes');
    expect(post.request.method).toBe('POST');
    expect(post.request.body).toEqual({
      requestKey: expect.any(String), groupId, periodId, reportingCurrency: 'QAR', method: 'FULLY_OWNED_SAME_CURRENCY',
      openingBasis: 'INITIAL_CONSOLIDATION', exchangeRateSetVersionId: null,
      translationPolicyVersionId: null, translationRateDate: null, translationRateType: null,
      priorScopeVersionId: null, expectedGroupRevision: 7,
      supersedesScopeVersionId: null, supersedesComponentId: null,
    });
    post.flush({ value: scopeId });
    await creating;
    expect(navigate).toHaveBeenCalledWith(['/app/consolidation/scopes', scopeId]);
  });

  it('reconciles an uncertain save from the exact scoped version and does not resend', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    http.expectOne(optionsUrl).flush(scopeOptions);
    fixture.detectChanges();
    component.scopePeriodId = scopeOptions.periods[0].id;
    component.scopeMethod = 'FULLY_OWNED_SAME_CURRENCY';
    component.scopeCurrency = 'QAR';

    const creating = component.createScope();
    const post = http.expectOne(groupsUrl + '/scopes');
    const recoveryUrl = optionsUrl + '?requestKey=' + post.request.body.requestKey;
    post.flush({}, { status: 503, statusText: 'Unavailable' });
    await creating;
    expect(component.scopeCommand.uncertain()).toBe(true);
    const matchingScope = {
      id: scopeId, periodId: scopeOptions.periods[0].id, reportingCurrency: 'QAR',
      method: 'FULLY_OWNED_SAME_CURRENCY', openingBasis: 'INITIAL_CONSOLIDATION',
      exchangeRateSetVersionId: null, translationPolicyVersionId: null, translationRateDate: null,
      translationRateType: '', priorScopeVersionId: null, groupRevision: 7, status: 'DRAFT',
      supersedesScopeVersionId: null, supersedesComponentId: null,
    };
    const unbound = component.recoverScope();
    http.expectOne(recoveryUrl).flush({ ...scopeOptions, existingScopes: [matchingScope] });
    await unbound;
    expect(component.scopeCommand.uncertain()).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    const mismatch = component.recoverScope();
    http.expectOne(recoveryUrl).flush({ ...scopeOptions, recoveredScopeId: scopeId,
      existingScopes: [{ ...matchingScope, reportingCurrency: 'USD' }] });
    await mismatch;
    expect(component.scopeCommand.uncertain()).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    const recovering = component.recoverScope();
    http.expectOne(recoveryUrl).flush({ ...scopeOptions, recoveredScopeId: scopeId, existingScopes: [matchingScope] });
    await recovering;
    expect(component.scopeCommand.uncertain()).toBe(false);
    expect(navigate).toHaveBeenCalledWith(['/app/consolidation/scopes', scopeId]);
    http.expectNone(request => request.method === 'POST' && request.url === groupsUrl + '/scopes');
  });

  it('refreshes pinned group basis after a stale refusal without retrying creation', async () => {
    const { fixture, component } = open(overview([createdGroup]));
    component.selectScopeGroup(groupId);
    fixture.detectChanges();
    http.expectOne(optionsUrl).flush(scopeOptions);
    fixture.detectChanges();
    component.scopePeriodId = scopeOptions.periods[0].id;
    component.scopeMethod = 'FULLY_OWNED_SAME_CURRENCY';
    component.scopeCurrency = 'QAR';
    const creating = component.createScope();
    http.expectOne(groupsUrl + '/scopes').flush({ code: 'generation.stale', message: 'The group changed.' },
      { status: 409, statusText: 'Conflict' });
    await creating;
    expect(component.scopeCommand.uncertain()).toBe(false);
    expect(component.scopeValidation()).toContain('group basis changed');
    http.expectOne(optionsUrl).flush({ ...scopeOptions, groupRevision: 8 });
    fixture.detectChanges();
    http.expectNone(request => request.method === 'POST' && request.url === groupsUrl + '/scopes');
  });
});

describe('consolidation correction handoff context', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    sessionStorage.clear();
    TestBed.configureTestingModule({
      imports: [ConsolidationOverview],
      providers: [provideHttpClient(), provideHttpClientTesting(),
        provideRouter([{ path: 'app/consolidation', component: ConsolidationOverview }])],
    });
    TestBed.inject(SessionService).current.set({ userId: actorId, firmId, generation: '1', staff: true });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try { http.verify({ ignoreCancelled: true }); }
    finally { TestBed.resetTestingModule(); sessionStorage.clear(); vi.restoreAllMocks(); }
  });

  it('binds the correction scope, group and component identities to the authorized handoff', async () => {
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl(
      `/app/consolidation?correctionScopeId=${scopeId}&correctionGroupId=${groupId}&correctionComponentId=${componentId}`, ConsolidationOverview);
    const component = await navigation;
    http.expectOne(groupsUrl).flush(overview([{ ...createdGroup, scopes: [correctionScope] }]));
    expect(component.correctionContext()).toEqual({
      state: 'valid', group: { ...createdGroup, scopes: [correctionScope] }, scope: correctionScope, componentId,
    });
    harness.fixture.detectChanges();
    http.expectOne(optionsUrl + '?correctionScopeId=' + scopeId).flush(scopeOptions);
    harness.fixture.detectChanges();
    expect(component.scopeGroupId()).toBe(groupId);
    component.selectScopeGroup(otherGroupId);
    expect(component.scopeGroupId()).toBe(groupId);
    expect(harness.routeNativeElement?.textContent).toContain('Correct a component in a new scope version');
    expect(harness.routeNativeElement?.textContent).toContain('newly reviewed component package');
    expect(harness.routeNativeElement?.textContent).toContain('original scope, component, package and prior run remain');
    expect(harness.routeNativeElement?.textContent).toContain('Correction source scope');
    expect(harness.routeNativeElement?.textContent).toContain(scopeId);
    expect(harness.routeNativeElement?.textContent).toContain('Correction source component');
    expect(harness.routeNativeElement?.textContent).toContain(componentId);
    const continueLink = Array.from(harness.routeNativeElement?.querySelectorAll('a') ?? [])
      .find(link => link.textContent?.includes('Continue to the existing new-scope form'));
    expect(continueLink).toBeDefined();
    expect(new URL(continueLink!.href).searchParams.get('correctionComponentId')).toBe(componentId);
    // NgModel applies the disabled state in a microtask.
    await Promise.resolve();
    expect(harness.routeNativeElement?.querySelector<HTMLSelectElement>('select[name="scopeGroup"]')?.disabled).toBe(true);
    http.expectNone(request => request.method === 'POST');
    component.scopePeriodId = scopeOptions.periods[0].id;
    await component.createScope();
    expect(component.scopeValidation()).toContain('retain the original reporting period');
    http.expectNone(request => request.method === 'POST');

    component.scopeOptions.reload();
    http.expectOne(optionsUrl + '?correctionScopeId=' + scopeId).flush({ ...scopeOptions,
      periods: [...scopeOptions.periods, { ...scopeOptions.periods[0], id: otherGroupId, code: 'FY2027' }],
      existingScopes: [correctionSourceOption] });
    harness.fixture.detectChanges();
    component.scopePeriodId = otherGroupId;
    await component.createScope();
    expect(component.scopeValidation()).toContain('retain the original reporting period');
    http.expectNone(request => request.method === 'POST');

    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    component.scopePeriodId = scopeOptions.periods[0].id;
    component.scopeMethod = correctionScope.method;
    component.scopeCurrency = 'QAR';
    const creating = component.createScope();
    const create = http.expectOne({ method: 'POST', url: groupsUrl + '/scopes' });
    expect(create.request.body.periodId).toBe(scopeOptions.periods[0].id);
    expect(create.request.body.supersedesScopeVersionId).toBe(scopeId);
    expect(create.request.body.supersedesComponentId).toBe(componentId);
    expect(create.request.body.expectedGroupRevision).toBe(7);
    create.flush({ value: '12121212-1212-4212-8212-121212121212' });
    await creating;
    expect(navigate).toHaveBeenCalledWith(['/app/consolidation/scopes', '12121212-1212-4212-8212-121212121212']);
  });

  it('loads approved translation settings without submitting and rejects a changed rate date', async () => {
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl(
      `/app/consolidation?correctionScopeId=${scopeId}&correctionGroupId=${groupId}&correctionComponentId=${componentId}`, ConsolidationOverview);
    const method = 'CONTROLLED_FOREIGN_OPERATION_TRANSLATION_V1';
    http.expectOne(groupsUrl).flush(overview([{ ...createdGroup, scopes: [{ ...correctionScope, method, currency: 'USD' }] }]));
    harness.fixture.detectChanges();
    http.expectOne(optionsUrl + '?correctionScopeId=' + scopeId).flush({ ...scopeOptions, existingScopes: [{ ...correctionSourceOption, method,
      reportingCurrency: 'USD', translationPolicyVersionId: actorId, exchangeRateSetVersionId: otherGroupId,
      translationRateDate: '2026-12-31', translationRateType: 'CLOSING' }] });
    harness.fixture.detectChanges();
    component.loadTranslationSettings(component.scopeOptions.data()!);
    expect([component.scopeMethod, component.scopeCurrency, component.scopePeriodId, component.scopePolicyId,
      component.scopeRateSetId, component.scopeRateDate, component.scopeRateType]).toEqual(
      [method, 'USD', scopeOptions.periods[0].id, actorId, otherGroupId, '2026-12-31', 'CLOSING']);
    component.scopeRateDate = '2026-12-30';
    await component.createScope();
    expect(component.scopeValidation()).toContain('original approved translation policy');
    http.expectNone(request => request.method === 'POST');
  });

  it('offers only the exact approved opening for a correction and refuses a reset to initial', async () => {
    const harness = await RouterTestingHarness.create();
    const component = await harness.navigateByUrl(
      `/app/consolidation?correctionScopeId=${scopeId}&correctionGroupId=${groupId}&correctionComponentId=${componentId}`, ConsolidationOverview);
    http.expectOne(groupsUrl).flush(overview([{ ...createdGroup, scopes: [correctionScope] }]));
    harness.fixture.detectChanges();
    const prior = { id: actorId, periodId: groupId, periodCode: 'FY2025', nextPeriodId: scopeOptions.periods[0].id,
      currency: 'QAR', method: correctionScope.method, translationPolicyVersionId: null, version: 1, approvedRun: 'a'.repeat(64) };
    http.expectOne(optionsUrl + '?correctionScopeId=' + scopeId).flush({ ...scopeOptions,
      approvedPriorScopes: [prior, { ...prior, id: otherGroupId }, { ...prior, approvedRun: 'b'.repeat(64) }],
      existingScopes: [{ ...correctionSourceOption, openingBasis: 'APPROVED_PRIOR_SCOPE',
        priorScopeVersionId: actorId, openingRunHash: prior.approvedRun }] });
    harness.fixture.detectChanges();
    component.scopePeriodId = prior.nextPeriodId;
    component.scopeMethod = prior.method;
    component.scopeCurrency = 'QAR';
    expect(component.priorOptions(component.scopeOptions.data()!)).toEqual([prior]);
    await component.createScope();
    expect(component.scopeValidation()).toContain('original method, currency and opening basis');
    component.scopeBasis = 'PRIOR';
    component.scopePriorId = otherGroupId;
    await component.createScope();
    expect(component.scopeValidation()).toContain('original approved opening run');
    http.expectNone(request => request.method === 'POST');
  });

  it('rejects a stale, unknown, malformed or wrong-group correction source', () => {
    const authorized = [{ ...createdGroup, scopes: [correctionScope] },
      { id: otherGroupId, code: 'OTHER', name: 'Other Group', scopes: [] }];
    expect(resolveCorrectionContext(authorized, scopeId, otherGroupId, componentId).state).toBe('wrong-group');
    expect(resolveCorrectionContext(authorized, '11111111-1111-4111-8111-111111111111', groupId, componentId).state).toBe('unavailable');
    expect(resolveCorrectionContext(authorized, scopeId, groupId, 'unknown').state).toBe('invalid');
    expect(resolveCorrectionContext(authorized, scopeId, groupId, null).state).toBe('invalid');
    expect(resolveCorrectionContext(null, scopeId, groupId, componentId).state).toBe('pending');
    expect(resolveCorrectionContext(authorized, null, null, null).state).toBe('none');
  });
});
