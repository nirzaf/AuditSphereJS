import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../../core/session';
import { AuditPlan, decodePlan } from './plan';
import { decodeAuditPlanRead } from './plan-contracts';

const id1 = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';
const id3 = '33333333-3333-4333-8333-333333333333';
const id4 = '44444444-4444-4444-8444-444444444444';
const hash64 = 'b'.repeat(64);
const fieldworkPayload = { engagementId: id1, canManageFieldwork: true, procedures: [
  { id: id4, sourceProcedureId: 'AWP-01-01', title: 'Inspect revenue evidence', applicabilityStatus: 'APPLICABLE', status: 'PLANNED', riskId: null, workpaperId: null },
] };

/** A complete audit-plan payload as the API returns it for a Manager with a draft calculation. */
const planPayload = {
  engagementId: id1,
  professionalWorkBlocked: false,
  materiality: {
    id: id2,
    preparedByUserId: id3,
    benchmarkSource: 'Revenue',
    benchmarkVersion: '1.0',
    rationale: 'Standard commercial entity benchmark',
    benchmarkAmount: '10000000.00',
    rateApplied: '0.0100',
    overallMateriality: '100000.00',
    performanceMateriality: '75000.00',
    clearlyTrivialThreshold: '5000.00',
    qualitativeConsiderations: 'First year audit consideration',
    status: 'SUBMITTED',
    approvedByUserId: null,
    approvedAt: null,
  },
  canApproveMateriality: true,
  risks: [
    {
      id: id3,
      accountArea: 'Revenue',
      description: 'Risk of premature revenue recognition',
      assertion: 'Cutoff',
      severity: 'HIGH',
      status: 'ASSESSED',
    },
  ],
  populations: [
    {
      id: id2,
      purpose: 'Sales invoice testing',
      assertion: 'Occurrence',
      rowCount: 1500,
      monetaryControlTotal: '10500000.00',
      currency: 'QAR',
      status: 'EXTRACTED',
    },
  ],
  findings: [{ id: id1, findingType: 'MISSTATEMENT', status: 'UNRESOLVED', monetaryAmount: '12000.00' }],
  workpapers: [{ id: id2, index: 'B.01', title: 'Revenue Substantive Testing', status: 'IN_PROGRESS', revision: 1 }],
  materialitySource: {
    mappingVersionId: id3,
    mappingVersion: 1,
    datasetId: id1,
    datasetDigest: hash64,
    currency: 'QAR',
    datasetRevision: 1,
    periodId: id4,
    bookId: null,
    basis: 'ACCRUAL',
    legalEntityKey: 'TEST',
    periodStart: '2026-01-01',
    periodEnd: '2026-12-31',
    options: [{ kind: 'REVENUE', destinationCode: 'REV', label: 'Total Revenue', amount: '10000000.00', lineCount: 45 }],
  },
  materialitySourceMessage: null,
  materialityContexts: [{ mappingId: id3, mappingVersion: 1, datasetId: id1, datasetRevision: 1, periodId: id4, bookId: null,
    periodStart: '2026-01-01', periodEnd: '2026-12-31', basis: 'ACCRUAL', currency: 'QAR', legalEntityKey: 'TEST', datasetDigest: hash64,
    eligible: true, blocker: null }],
  latestCalculation: {
    assessmentId: id2,
    state: 'DRAFT',
    route: 'NORMAL',
    benchmarkKind: 'REVENUE',
    destinationCode: 'REV',
    benchmarkAmount: '10000000.00',
    currency: 'QAR',
    sourceLineCount: 45,
    mappingVersionNumber: 1,
    ratePercent: '1.00',
    performancePercent: '75.00',
    trivialPercent: '5.00',
    planningMateriality: '100000.00',
    tolerableError: '75000.00',
    sadThreshold: '5000.00',
    policyVersion: '2026.1',
    mappingVersionId: id3,
    datasetId: id1,
    datasetDigest: hash64,
    rounding: null,
  },
  rateRanges: [{ kind: 'REVENUE', minRatePercent: '0.50', maxRatePercent: '2.00' }],
  performanceMin: '50.00',
  performanceMax: '85.00',
  trivialMin: '3.00',
  trivialMax: '5.00',
  riskRuleVersion: 'ISA-315-R2',
  routing: [
    {
      riskId: id3,
      area: 'Revenue',
      assertion: 'Cutoff',
      significanceDecision: 'SIGNIFICANT',
      assessmentId: id2,
      assessedByUserId: id2,
      band: 'HIGH',
      likelihood: 4,
      magnitude: 4,
      fraudRisk: true,
      route: 'PARTNER_REVIEW',
      partnerReviewRequired: true,
      partnerCleared: false,
      partnerName: null,
      ownerName: 'Senior Auditor',
      ownerLevel: 'SENIOR',
      criticalEstimate: true,
    },
  ],
  team: [
    {
      assignmentId: id1,
      userId: id3,
      name: 'Audit Senior',
      level: 'SENIOR',
      levelLabel: 'Senior Auditor',
      authorizationRole: 'AuditStaff',
      certified: true,
    },
  ],
  canAssignOwners: true,
  isPartner: true,
  fsliStratification: [],
  milestonePlan: {
    id: id2,
    engagementId: id1,
    periodEnd: '2026-12-31',
    statutoryFilingCutoff: '2027-04-30',
    fieldworkStartDate: '2027-01-07',
    draftReportDate: '2027-03-13',
    finalReportDate: '2027-04-15',
    archiveDeadlineDate: '2027-06-14',
    adjustmentReason: null,
    warningOverrideReason: null,
    warnings: [],
    revision: 1,
    scheduledByUserId: id3,
    scheduledAt: '2026-10-06T12:00:00Z',
    canConfigure: true,
  },
  canApplyPracticalRounding: false,
};

/** The effective draft after a practical rounding of PM 100,000.00 to 99,000.00 (STE 3.2). */
const roundedPayload = {
  ...planPayload,
  canApplyPracticalRounding: true,
  latestCalculation: {
    ...planPayload.latestCalculation,
    rounding: {
      decidedAt: '2026-10-06T12:30:00Z',
      decidedByUserId: id3,
      rationale: 'Rounded to the nearest thousand for presentation.',
      adjustedPlanningMateriality: '99000.00',
      adjustedTolerableError: '74000.00',
      adjustedSadThreshold: '4950.00',
      planningDeltaPercent: '-1.00',
      tolerableDeltaPercent: '-1.33',
      sadDeltaPercent: '-1.00',
    },
  },
};

describe('Audit Plan Contracts', () => {
  it('decodes a complete audit plan payload', () => {
    const decoded = decodePlan(planPayload, 'plan');
    expect(decoded.engagementId).toBe(id1);
    expect(decoded.professionalWorkBlocked).toBe(false);
    expect(decoded.materiality?.benchmarkSource).toBe('Revenue');
    expect(decoded.risks.length).toBe(1);
    expect(decoded.populations.length).toBe(1);
    expect(decoded.populations[0].rowCount).toBe(1500);
    expect(decoded.findings[0].monetaryAmount).toBe('12000.00');
    expect(decoded.workpapers[0].index).toBe('B.01');
    expect(decoded.latestCalculation?.planningMateriality).toBe('100000.00');
    expect(decoded.latestCalculation?.rounding).toBeNull();
    expect(decoded.routing[0].fraudRisk).toBe(true);
    // STE v2.2 section 4.2.4 (ADR-0017): the recorded critical-estimate flag is part of the routing contract.
    expect(decoded.routing[0].criticalEstimate).toBe(true);
    expect(decoded.routing[0].assessedByUserId).toBe(id2);
    expect(decoded.team[0].name).toBe('Audit Senior');
    expect(decoded.isPartner).toBe(true);
    expect(decoded.canApplyPracticalRounding).toBe(false);
    expect(decoded.milestonePlan?.statutoryFilingCutoff).toBe('2027-04-30');
    expect(decoded.milestonePlan?.archiveDeadlineDate).toBe('2027-06-14');
  });

  it('rejects invalid plan payloads', () => {
    expect(() => decodePlan(null, 'plan')).toThrow();
    expect(() => decodePlan({}, 'plan')).toThrow();
    expect(() => decodePlan({ engagementId: 'not-a-uuid' }, 'plan')).toThrow();
  });

  it('requires the server rounding flag and keeps rounded figures as exact decimals', () => {
    const withoutFlag: Record<string, unknown> = { ...planPayload };
    delete withoutFlag['canApplyPracticalRounding'];
    expect(() => decodePlan(withoutFlag, 'plan')).toThrow();
    expect(() => decodePlan({ ...planPayload, canApplyPracticalRounding: 'yes' }, 'plan')).toThrow();

    const rounded = decodePlan(roundedPayload, 'plan');
    expect(rounded.canApplyPracticalRounding).toBe(true);
    expect(rounded.latestCalculation?.rounding?.adjustedPlanningMateriality).toBe('99000.00');
    expect(rounded.latestCalculation?.rounding?.planningDeltaPercent).toBe('-1.00');

    const numericRounding = {
      ...roundedPayload,
      latestCalculation: {
        ...roundedPayload.latestCalculation,
        rounding: { ...roundedPayload.latestCalculation.rounding, adjustedPlanningMateriality: 99000 },
      },
    };
    expect(() => decodePlan(numericRounding, 'plan')).toThrow();
  });
});

it('refuses an unavailable response that contradicts the service or carries planning data', () => {
  const status = { engagementId: id1, auditPlanningAvailability: 'UNAVAILABLE_FOR_SERVICE', serviceRoute: 'InternalAudit' };
  expect(() => decodeAuditPlanRead({ ...status, serviceRoute: 'FinancialStatementAudit' }, '')).toThrow();
  expect(() => decodeAuditPlanRead({ ...status, risks: [] }, '')).toThrow();
  expect(() => decodeAuditPlanRead({ ...status, auditPlanningAvailability: 'unknown' }, '')).toThrow();
});

describe('Practical rounding form (STE 3.2)', () => {
  afterEach(() => {
    try { TestBed.inject(HttpTestingController).verify({ ignoreCancelled: true }); }
    finally { TestBed.resetTestingModule(); }
  });

  /** Renders the audit plan and answers its two scoped workspace reads. */
  function render(payload: object, fieldwork: object | null = fieldworkPayload, mappingId: string | null = null) {
    const params = new BehaviorSubject(convertToParamMap({ id: id1 }));
    const queryParams = new BehaviorSubject(convertToParamMap(mappingId ? { mappingId } : {}));
    TestBed.configureTestingModule({
      imports: [AuditPlan],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: params, queryParamMap: queryParams,
          snapshot: { queryParamMap: convertToParamMap(mappingId ? { mappingId } : {}) } } },
      ],
    });
    TestBed.inject(SessionService).current.set({ userId: id3, firmId: id2, generation: '1', staff: true });
    const http = TestBed.inject(HttpTestingController);
    const f = TestBed.createComponent(AuditPlan);
    f.detectChanges();
    http.expectNone(`/api/ui/engagements/${id1}/fieldwork`);
    http.expectOne(`/api/ui/engagements/${id1}/audit-plan${mappingId ? `?mappingId=${encodeURIComponent(mappingId)}` : ''}`).flush(payload);
    f.detectChanges();
    if (fieldwork) http.expectOne(`/api/ui/engagements/${id1}/fieldwork`).flush(fieldwork);
    else http.expectNone(`/api/ui/engagements/${id1}/fieldwork`);
    f.detectChanges();
    return f;
  }

  const renewal = { serviceProfileId: 'Current audit', previousScope: { serviceProfileId: null, periodStart: '2025-01-01', periodEnd: '2025-12-31' },
    expectedVersion: 4, expectedPlanDigest: hash64, sections: ['terms', 'materiality'],
    periodStart: '2026-01-01', periodEnd: '2026-12-31' };

  const workprogram = { catalogCode: 'REV23-STD-AUDIT', catalogVersion: 1, catalogSha256: hash64, adoptionVersion: 2,
    total: 170, libraries: [{ versionId: id1, digest: hash64, procedures: 5 }] };
  const initialApproval = { workprogram, expectedVersion: 3, expectedPlanDigest: hash64, periodStart: '2026-01-01', periodEnd: '2026-12-31',
    publication: 1, reviewedProcedures: 9, mandate: 'ACCEPTED_LETTER', fieldworkStart: '2027-01-12', draftReport: '2027-02-10',
    finalReport: '2027-03-01', filingCutoff: '2027-04-30', team: [
      { name: 'Lead', role: 'ENGAGEMENT PARTNER' }, { name: 'Manager', role: 'AUDIT MANAGER' }, { name: 'Preparer', role: 'AUDIT ASSOCIATE' },
    ] };

  it('shows the current source, team and schedule beside renewal changes and rejects incomplete details', () => {
    const changed = { ...renewal, currentPlan: initialApproval, sections: ['staffing', 'milestones'] };
    const panel = render({ ...planPayload, renewal: changed }).nativeElement.querySelector('[data-plan-renewal]');
    for (const value of ['REV23-STD-AUDIT', 'Catalogue version 1', 'Adoption 2', '170 procedures', id1, hash64,
      '5 linked procedures', 'Trial balance publication 1', '9 planning procedures reviewed', 'Manager · AUDIT MANAGER',
      'Fieldwork 2027-01-12', 'Draft report 2027-02-10', 'Final report 2027-03-01', 'Filing cutoff 2027-04-30'])
      expect(panel.textContent).toContain(value);
    for (const patch of [{ team: [] }, { reviewedProcedures: 0 }, { periodMappingVersion: 2 }, { filingCutoff: 'bad' }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...changed, currentPlan: { ...initialApproval, ...patch } } }, 'plan')).toThrow();
  });

  it('rejects incomplete or inconsistent workprogram references before sign-off', () => {
    const panel = render({ ...planPayload, initialApproval: { ...initialApproval, workprogram: { ...workprogram, libraries: [] } } })
      .nativeElement.querySelector('[data-plan-workprogram]');
    expect(panel.textContent).toContain('linked library versions (0)');
    expect(panel.querySelector('li')).toBeNull();
    for (const patch of [{ total: 8 }, { adoptionVersion: 0 }, { catalogCode: ' ' }, { catalogVersion: 0 },
      { catalogSha256: 'invalid' }, { libraries: [...workprogram.libraries, ...workprogram.libraries] },
      { libraries: [{ versionId: id2, digest: hash64, procedures: 171 }] },
      { libraries: [{ versionId: id2, digest: hash64, procedures: 0 }] }]) {
      expect(() => decodePlan({ ...planPayload, initialApproval: { ...initialApproval, workprogram: { ...workprogram, ...patch } } }, 'plan')).toThrow();
    }
  });

  it('refuses incomplete and conflicting initial approvals', () => {
    for (const changes of [{ team: [] }, { reviewedProcedures: 0 }, { mandate: 'UNKNOWN' }, { periodEnd: '2025-12-31' }])
      expect(() => decodePlan({ ...planPayload, initialApproval: { ...initialApproval, ...changes } }, 'plan')).toThrow();
    const f = render({ ...planPayload, initialApproval, renewal });
    expect(f.nativeElement.querySelector('[data-plan-approval], [data-plan-renewal]')).toBeNull();
  });

  it('distinguishes an accepted period mapping from a publication and rejects conflicting sources', () => {
    for (const changes of [{ accountingBasis: 'Accrual' }, { publication: null }, { periodMappingVersion: 1 }, { publication: null, periodMappingVersion: 0 }])
      expect(() => decodePlan({ ...planPayload, initialApproval: { ...initialApproval, ...changes } }, 'plan')).toThrow();
    const f = render({ ...planPayload, initialApproval: { ...initialApproval, publication: null, periodMappingVersion: 3, accountingBasis: 'Accrual' } });
    const panel = f.nativeElement.querySelector('[data-plan-approval]');
    expect(panel.textContent).toContain('Mapping version 3');
    expect(panel.textContent).toContain('Accounting basis · Accrual');
    expect(panel.textContent).not.toContain('Trial balance publication');
  });

  const reportingProfile = { id: id1, approvalId: id2, revision: 2, currency: 'QAR', framework: 'Synthetic framework',
    edition: '2026', periodRule: 'Calendar year', accountingMethod: 'Accrual', reviewHierarchy: 'Independent review', templateFamily: 'Annual' };

  it('distinguishes the engagement and balance currencies and refuses inconsistent review data', () => {
    const changed = { ...renewal, previousScope: { ...renewal.previousScope, currency: 'QAR' },
      currency: 'USD', balanceCurrency: 'QAR', sections: ['scope'] };
    const panel = render({ ...planPayload, renewal: changed }).nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('Previously approved engagement currency · QAR');
    expect(panel.textContent).toContain('Engagement currency · USD');
    expect(panel.textContent).toContain('Trial balance currency · QAR');
    expect(panel.textContent).toContain('No conversion');
    expect(panel.textContent).toContain('No approved reporting framework');
    for (const patch of [{ currency: 'usd' }, { balanceCurrency: null }, { sections: ['terms'] }, { reportingProfile }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...changed, ...patch } }, 'plan')).toThrow();
    expect(() => decodePlan({ ...planPayload, initialApproval: { ...initialApproval, currency: 'QAR' } }, 'plan')).toThrow();
  });

  it.each(['initialApproval', 'renewal'])('shows the exact reporting profile at %s', stage => {
    const data = stage === 'renewal' ? { ...renewal, sections: ['reporting'] } : initialApproval;
    const panel = render({ ...planPayload, [stage]: { ...data, reportingProfile } }).nativeElement.querySelector('[data-reporting-profile]');
    expect(panel.textContent).toContain('Synthetic framework');
    expect(panel.textContent).toContain('2026');
    expect(panel.textContent).toContain('Independent review');
  });

  it.each(['SCOPE_MISMATCH', 'INDEPENDENT_REVIEW'])('explains %s and withholds conflicting approval controls', reason => {
    const page = render({ ...planPayload, initialApproval, reportingBlocker: { reason, revision: 3 } }).nativeElement;
    const notice = page.querySelector('[data-reporting-blocker]').textContent;
    expect(notice).toContain('revision 3');
    expect(notice).toContain(reason === 'SCOPE_MISMATCH' ? 'activation, period or currency' : 'independent method-owner approval');
    expect(page.querySelector('[data-plan-approval]')).toBeNull();
    for (const blocker of [{ revision: 0, reason }, { revision: 3, reason: 'OTHER' }])
      expect(() => decodePlan({ ...planPayload, reportingBlocker: blocker }, 'plan')).toThrow();
  });

  it('compares only changed fields against the last approved profile', () => {
    const previous = { ...reportingProfile, revision: 1, edition: '2025', id: id3, approvalId: id4 };
    const changed = { ...renewal, sections: ['reporting'], reportingProfile, previousReportingProfile: previous };
    const page = render({ ...planPayload, renewal: changed }).nativeElement;
    expect(page.querySelectorAll('[data-previous-reporting]')).toHaveLength(1);
    expect(page.querySelector('[data-previous-reporting]').textContent).toContain('2025');
    expect(page.textContent).toContain('Compared with revision 1');
    for (const patch of [{ revision: 2 }, { id: id1 }, { approvalId: id2 }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...changed, previousReportingProfile: { ...previous, ...patch } } }, 'plan')).toThrow();
  });

  it('rejects incomplete reporting profile revisions', () => {
    const changed = { ...renewal, sections: ['reporting'] };
    const panel = render({ ...planPayload, renewal: changed }, null).nativeElement.querySelector('[data-plan-renewal]');
    expect(panel).toBeNull();
    for (const invalid of [null, ...[{ revision: 0 }, { edition: ' ' }, { currency: 'qr' }, { approvalId: null }]
      .map(change => ({ ...reportingProfile, ...change }))])
      expect(() => decodePlan({ ...planPayload, renewal: { ...changed, reportingProfile: invalid } }, 'plan')).toThrow();
  });

  it('compares the approved and replacement bases on source changes', () => {
    const replacement = { ...renewal, sections: ['source'], previousAccountingBasis: 'Statutory', accountingBasis: 'Accrual' };
    const panel = render({ ...planPayload, renewal: replacement }).nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('Accounting basis · Accrual');
    expect(panel.textContent).toContain('Previously approved accounting basis · Statutory');
    for (const accountingBasis of ['  ', 'x'.repeat(51), 42])
      expect(() => decodePlan({ ...planPayload, renewal: { ...replacement, accountingBasis } }, 'plan')).toThrow();
  });

  it('reviews only accepted proposal terms and flags different engagement and proposal profiles', () => {
    const letter = { documentId: id1, letterSha256: 'a'.repeat(64), amended: false, authorizedAt: '2026-10-26T18:08:00Z',
      dispatchedAt: '2026-10-26T19:08:00Z', dispatchChannel: 'EMAIL', acceptedAt: '2026-10-27T08:00:00Z', acceptanceChannel: 'IN_PERSON' };
    const acceptedProposal = { letter, revision: '9007199254740993', serviceProfileId: 'IFRS audit', scope: 'Audit <em>only</em>',
      deliverables: 'Audit report', exclusions: '', timeline: '', dependencies: 'Final ledger' };
    const details = { ...renewal, mandate: 'ACCEPTED_LETTER', acceptedProposal };
    const panel = render({ ...planPayload, renewal: details }).nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('Accepted proposal · Revision 9007199254740993');
    expect(panel.textContent).toContain('different service profiles');
    expect(panel.textContent).toContain('Audit <em>only</em>');
    expect(panel.textContent).toContain('None recorded');
    expect(panel.textContent).toContain('Final ledger');
    expect(panel.textContent).toContain('Client accepted · In person');
    expect(panel.textContent).toContain('27 Oct 2026, 08:00 UTC');
    expect(panel.querySelector('a[download]').getAttribute('href')).toBe('/api/commercial/documents/' + id1 + '/download');
    for (const patch of [{ documentId: '../' }, { letterSha256: 'short' }, { dispatchChannel: 'OTHER' },
      { dispatchedAt: letter.acceptedAt, acceptedAt: letter.authorizedAt }, { authorizedAt: letter.acceptedAt },
      { acceptanceChannel: 'SIGNED_LETTER' }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...details, acceptedProposal: { ...acceptedProposal,
        letter: { ...letter, ...patch } } } }, 'plan')).toThrow();
    for (const bad of [{ mandate: 'RECEIPTED_PROPOSAL' }, { acceptedProposal: { ...acceptedProposal, revision: '0' } },
      { acceptedProposal: { ...acceptedProposal, scope: ' ' } }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...details, ...bad } }, 'plan')).toThrow();
  });

  it('directs reviewers to the amended letter and labels the original proposal as a comparison', () => {
    const amendedTerms = { scope: 'New <scope>', deliverables: 'New report', timeline: null, exclusions: null, dependencies: 'Ledger' };
    const letter = { amendedTerms, documentId: id2, letterSha256: 'b'.repeat(64), amended: true, authorizedAt: '2026-10-26T18:08:00Z',
      dispatchedAt: '2026-10-26T18:08:00Z', dispatchChannel: 'EMAIL', acceptedAt: '2026-10-26T19:00:00Z', acceptanceChannel: 'EMAIL' };
    const acceptedProposal = { letter, revision: '1', serviceProfileId: 'Audit', scope: 'Original scope',
      deliverables: 'Report', exclusions: '', timeline: '', dependencies: '' };
    const details = { ...renewal, mandate: 'ACCEPTED_LETTER', acceptedProposal };
    const panel = render({ ...planPayload, renewal: details }).nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('The client accepted an amended letter');
    expect(panel.textContent).toContain('Original proposal for comparison · Revision 1');
    const current = panel.querySelector('[data-amended-terms]');
    expect(current.textContent).toContain('New <scope>');
    expect(current.textContent).not.toContain('Original scope');
    expect(current.textContent).toContain('None recorded');
    for (const patch of [{ amended: false }, { amendedTerms: { ...amendedTerms, scope: ' ' } }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...details, acceptedProposal: { ...acceptedProposal,
        letter: { ...letter, ...patch } } } }, 'plan')).toThrow();
    expect(panel.querySelector('a[download]').getAttribute('href')).toBe('/api/commercial/documents/' + id2 + '/download');
  });

  it('shows only a versioned receipted service and renders the accepted wording as text', () => {
    const issued = { service: 'Annual <em>audit</em>', issuedAt: '2026-10-26T18:08:00.000Z' };
    const details = { ...renewal, mandate: 'ACCEPTED_LETTER', receiptedProposalRevision: 3, receiptedService: issued };
    const panel = render({ ...planPayload, renewal: details }).nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('Service on the receipted proposal · Annual <em>audit</em>');
    expect(panel.textContent).toContain('Letter issued · 26 Oct 2026, 18:08 UTC');
    expect(panel.querySelector('bdi em')).toBeNull();
    for (const bad of [{ mandate: null }, { receiptedProposalRevision: null }, { receiptedService: { ...issued, service: '   ' } },
      { receiptedService: { ...issued, issuedAt: 'unknown' } }, { receiptedService: { ...issued, service: 'x'.repeat(201) } }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...details, ...bad } }, 'plan')).toThrow();
  });

  it('shows separate acceptance and advance evidence when renewing a signed mandate', () => {
    const signedPdfVerifiedAt = '2026-10-26T18:08:00.000Z';
    const details = { ...renewal, mandate: 'ACCEPTED_LETTER', signedPdfVerifiedAt, receiptedProposalRevision: 3 };
    const f = render({ ...planPayload, renewal: details });
    const panel = f.nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('Accepted engagement letter');
    expect(panel.textContent).toContain('Signed PDF reviewed by a Partner · 26 Oct 2026, 18:08 UTC');
    expect(panel.textContent).toContain('Proposal revision 3');
    for (const bad of [{ mandate: 'RECEIPTED_PROPOSAL' }, { signedPdfVerifiedAt: 'unverified' }, { receiptedProposalRevision: 0 }])
      expect(() => decodePlan({ ...planPayload, renewal: { ...details, ...bad } }, 'plan')).toThrow();
  });

  it('confirms the initial plan separately and refuses an unexpected result version', async () => {
    const f = render({ ...planPayload, initialApproval });
    const http = TestBed.inject(HttpTestingController);
    const panel = (f.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-plan-approval]')!;
    expect(panel.textContent).toContain('Accepted engagement letter');
    expect(panel.textContent).toContain('2027-04-30');
    const button = panel.querySelector('button')!;
    expect(button.disabled).toBe(true);
    const reason = panel.querySelector('textarea')!;
    reason.value = 'Reviewed staffing and milestones.';
    reason.dispatchEvent(new Event('input'));
    f.detectChanges();
    panel.querySelector('input')!.click();
    f.detectChanges();
    button.click();
    button.click();
    const request = http.expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/audit-plan/approval` });
    expect(request.request.body).toMatchObject({ expectedVersion: 3, expectedPlanDigest: hash64, reason: reason.value, reviewed: true });
    request.flush({ state: 'FIELDWORK_EXECUTION', version: 3 });
    await f.whenStable();
    f.detectChanges();
    expect(button.disabled).toBe(true);
    expect(f.nativeElement.textContent).toContain('Approval could not be confirmed');
    http.expectNone(r => r.method === 'POST');
  });

  it('rejects ambiguous renewal previews and hides approval on a blocked plan', () => {
    for (const sections of [[], ['terms', 'terms'], ['unknown']]) {
      expect(() => decodePlan({ ...planPayload, renewal: { ...renewal, sections } }, 'plan')).toThrow();
    }
    const f = render({ ...planPayload, professionalWorkBlocked: true, renewal });
    expect(f.nativeElement.querySelector('[data-plan-renewal]')).toBeNull();
  });

  it('compares the recorded scope with the current engagement before renewal', () => {
    const payload = { ...renewal, sections: ['scope'] };
    const f = render({ ...planPayload, renewal: payload });
    const panel = f.nativeElement.querySelector('[data-plan-renewal]');
    expect(panel.textContent).toContain('Engagement service profile · Current audit');
    expect(panel.textContent).toContain('Previously approved service profile · Not recorded');
    expect(panel.textContent).toContain('Previously approved period · 2025-01-01 to 2025-12-31');
    expect(() => decodePlan({ ...planPayload, renewal: { ...payload, previousScope: null } }, 'plan')).toThrow();
  });

  const submission = { expectedVersion: 7, expectedPlanDigest: hash64, submissionVersion: 2, submittedProcedures: 122 };
  const fieldwork = { returnReason: 'Correct the schedule', renewed: true, submission };

  it('suppresses submission during renewal and rejects malformed review evidence', () => {
    const f = render({ ...planPayload, fieldwork, renewal });
    expect(f.nativeElement.querySelector('[data-fieldwork-submission]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-return-reason]').textContent).toContain(fieldwork.returnReason);
    for (const patch of [{ expectedVersion: 0 }, { submittedProcedures: 0 }, { submissionVersion: 0 }, { expectedPlanDigest: 'invalid' }])
      expect(() => decodePlan({ ...planPayload, fieldwork: { ...fieldwork, submission: { ...submission, ...patch } } }, 'plan')).toThrow();
    expect(() => decodePlan({ ...planPayload, fieldwork: { ...fieldwork, returnReason: null } }, 'plan')).toThrow();
  });

  it('explains a new workprogram submission and rejects invalid catalog details', () => {
    const payload = (programCode: string, programVersion: number) => ({ ...planPayload,
      fieldwork: { ...fieldwork, submission: { ...submission, pendingProgram: { programCode, programVersion } } } });
    const f = render(payload('REV23-STD-AUDIT', 1));
    const panel = f.nativeElement.querySelector('[data-fieldwork-submission]');
    expect(panel.textContent).toContain('REV23-STD-AUDIT · Version 1 · 122 procedures ready');
    expect(panel.textContent).toContain('record workprogram submission 2');
    expect(panel.querySelector('button').disabled).toBe(true);
    expect(() => decodePlan(payload(' ', 1), 'plan')).toThrow();
    expect(() => decodePlan(payload('REV23-STD-AUDIT', 0), 'plan')).toThrow();
  });

  it('confirms the exact fieldwork submission once and rejects a receipt for the wrong state', async () => {
    const f = render({ ...planPayload, fieldwork: { ...fieldwork, returnReason: null, renewed: false } });
    const http = TestBed.inject(HttpTestingController);
    const host = f.nativeElement as HTMLElement;
    const panel = host.querySelector<HTMLElement>('[data-fieldwork-submission]')!;
    expect(panel.textContent).toContain('122 procedures submitted');
    const button = panel.querySelector('button')!;
    expect(button.disabled).toBe(true);
    panel.querySelector('input')!.click();
    f.detectChanges();
    button.click();
    button.click();
    const request = http.expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/audit-plan/submission` });
    expect(request.request.body).toEqual({ expectedVersion: 7, expectedPlanDigest: hash64, reviewed: true, idempotencyKey: expect.any(String) });
    request.flush({ state: 'FIELDWORK_EXECUTION', version: 8 });
    await f.whenStable();
    f.detectChanges();
    expect(host.textContent).toContain('Submission could not be confirmed');
    expect(button.disabled).toBe(true);
    http.expectNone(r => r.method === 'POST');
  });

  it('limits return to managerial review and distinguishes unavailable comparisons', () => {
    const rework = { expectedVersion: 5, sections: null };
    const active = render({ ...planPayload, rework, professionalWorkBlocked: false });
    expect(active.nativeElement.querySelector('[data-plan-rework]')).toBeNull();
    for (const patch of [{ expectedVersion: 0 }, { sections: ['scope', 'scope'] }, { sections: ['unsupported'] }])
      expect(() => decodePlan({ ...planPayload, rework: { ...rework, ...patch } }, 'plan')).toThrow();
  });

  it('says that returning an authorized report withdraws it', async () => {
    const f = render({ ...planPayload, professionalWorkBlocked: true, rework: { expectedVersion: 9, sections: ['milestones'], withdrawsReport: true } });
    const http = TestBed.inject(HttpTestingController), host = f.nativeElement as HTMLElement;
    const panel = host.querySelector<HTMLElement>('[data-plan-rework]')!, button = panel.querySelector('button')!;
    expect(panel.querySelector('h2')!.textContent).toBe('Withdraw the report');
    expect(panel.textContent).toContain('no signed copy has left the firm');
    expect(button.textContent).toContain('Withdraw the report');
    const reason = panel.querySelector('textarea')!;
    reason.value = 'A later event changes the disclosures';
    reason.dispatchEvent(new Event('input'));
    f.detectChanges();
    panel.querySelector('input')!.click();
    f.detectChanges();
    button.click();
    http.expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/audit-plan/rework` }).flush({ state: 'FIELDWORK_EXECUTION', version: 10 });
    // The page reloads the plan. The message shows with the new plan, not while it loads.
    await vi.waitFor(() => { TestBed.tick(); http.expectOne(r => r.method === 'GET' && r.url.endsWith('/audit-plan')).flush({ ...planPayload, rework: null }); });
    await f.whenStable();
    f.detectChanges();
    expect(host.querySelector('[data-plan-rework]')).toBeNull();
    expect(host.textContent).toContain('The report is withdrawn.');
  });

  it('requires refresh after an uncertain return and never posts an approval digest', async () => {
    const f = render({ ...planPayload, professionalWorkBlocked: true, rework: { expectedVersion: 5, sections: null } });
    const http = TestBed.inject(HttpTestingController);
    const host = f.nativeElement as HTMLElement;
    const panel = host.querySelector<HTMLElement>('[data-plan-rework]')!;
    expect(panel.textContent).toContain('could not be compared');
    expect(panel.textContent).toContain('must be recorded again afterwards');
    const button = panel.querySelector('button')!;
    const reason = panel.querySelector('textarea')!;
    expect(button.disabled).toBe(true);
    reason.value = 'Review the amended terms';
    reason.dispatchEvent(new Event('input'));
    f.detectChanges();
    panel.querySelector('input')!.click();
    f.detectChanges();
    button.click();
    button.click();
    const request = http.expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/audit-plan/rework` });
    expect(request.request.body).toEqual({ expectedVersion: 5, reviewed: true, reason: reason.value, idempotencyKey: expect.any(String) });
    request.flush({}, { status: 503, statusText: 'Unavailable' });
    await f.whenStable();
    f.detectChanges();
    expect(host.textContent).toContain('Return to fieldwork could not be confirmed');
    expect(button.disabled).toBe(true);
    http.expectNone(r => r.method === 'POST');
  });

  for (const status of [409, 503]) it('requires a new read before repeating a renewal after HTTP ' + status, async () => {
    const f = render({ ...planPayload, renewal });
    const http = TestBed.inject(HttpTestingController);
    const host = f.nativeElement as HTMLElement;
    const panel = host.querySelector<HTMLElement>('[data-plan-renewal]')!;
    const button = panel.querySelector('button')!;
    const reason = panel.querySelector('textarea')!;
    expect(button.disabled).toBe(true);
    reason.value = 'Reviewed changed terms and thresholds.';
    reason.dispatchEvent(new Event('input'));
    f.detectChanges();
    panel.querySelector('input')!.click();
    f.detectChanges();
    expect(button.disabled).toBe(false);
    button.click();
    button.click();
    const request = http.expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/audit-plan/renewal` });
    expect(request.request.body).toMatchObject({ expectedVersion: 4, expectedPlanDigest: hash64, reviewed: true, reason: reason.value });
    request.flush({}, { status, statusText: 'Refused' });
    await f.whenStable();
    f.detectChanges();
    expect(button.disabled).toBe(true);
    expect(host.textContent).toContain(status === 409 ? 'Approval was refused' : 'Approval could not be confirmed');
    button.click();
    http.expectNone(r => r.method === 'POST');
  });

  it.each([['AgreedUponProcedures', 'Agreed Upon Procedures'], ['InternalAudit', 'Internal Audit'], ['AccountsPreparation', 'Accounts Preparation']])(
    'shows %s as an unavailable professional plan without requesting fieldwork or commands', (serviceRoute, label) => {
      const f = render({ engagementId: id1, auditPlanningAvailability: 'UNAVAILABLE_FOR_SERVICE', serviceRoute }, null);
      const host = f.nativeElement as HTMLElement;
      const status = host.querySelector('[data-audit-planning-unavailable]');
      expect(status?.getAttribute('role')).toBe('status');
      expect(status?.textContent).toContain('Financial-statement audit planning is unavailable');
      expect(status?.textContent).toContain(label);
      expect(status?.querySelector('a')?.getAttribute('href')).toBe(`/app/engagements/${id1}`);
      expect(host.querySelector('audit-planning-command-review')).toBeNull();
      expect(host.querySelector('[aria-label="Audit plan navigation"]')).toBeNull();
      expect(host.querySelector('button')).toBeNull();
      TestBed.inject(HttpTestingController).expectNone((request) => request.method !== 'GET' ||
        request.url.includes('/commands/') || request.url.endsWith('/fieldwork'));
    });

  it('offers calculation on a limited plan only with explicit authority', () => {
    const view = render({ ...planPayload, limitedPlanning: true, canCalculateMateriality: true });
    expect((view.nativeElement as HTMLElement).textContent).toContain('Preview materiality calculation');
  });

  it('shows distinct audit areas, exact thresholds and the Partner route without an unavailable warning', () => {
    const row = { destinationCode: 'CASH', statementSection: 'ASSETS', balance: '-100.000000', absoluteBalance: '100.000000',
      currency: 'QAR', tolerableError: '50.000000', planningMateriality: '100.000000', band: 'RED', criticalEstimate: false,
      highInherentRisk: false, significantRisk: false, fraudRisk: false, performerRole: 'Audit Manager or above',
      reviewerRole: 'Engagement Partner', explanation: 'Absolute balance meets or exceeds planning materiality.' };
    const view = render({ ...planPayload, limitedPlanning: true,
      fsliStratification: ['Bank', 'Cash in hand'].map(auditArea => ({ ...row, auditArea })) });
    const root = view.nativeElement as HTMLElement;
    const panel = root.querySelector('[aria-labelledby="fsli-stratification-heading"]')!;
    expect(panel.querySelectorAll('tbody tr').length).toBe(2);
    expect(panel.textContent).toContain('100.000000 QAR');
    expect(panel.textContent).toContain('Engagement Partner');
    expect(root.textContent).not.toMatch(/line-item stratification (is|are) unavailable/i);
    expect(root.textContent).toContain('Populations are unavailable');
  });

  it('distinguishes unavailable registers from empty records and keeps exact paper revisions', () => {
    const view = render({ ...planPayload, limitedPlanning: true, workpapers: [{ ...planPayload.workpapers[0], revision: '9007199254740993' }] });
    const content = (view.nativeElement as HTMLElement).textContent;
    expect(content).toContain('9007199254740993');
    expect(content).toContain('Populations, findings and line-item stratification are unavailable');
    expect(content).not.toContain('0 findings');
    expect(content).not.toContain('No statutory milestone plan has been recorded');
    expect(content).not.toContain('Record a finding');
    expect(content).not.toContain('Preview materiality calculation');
  });

  it('creates or opens the authorized procedure workpaper and navigates to the existing editor', async () => {
    const f = render(planPayload);
    const http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const button = Array.from((f.nativeElement as HTMLElement).querySelectorAll('button'))
      .find((candidate) => candidate.textContent?.includes('Create WORKING workpaper')) as HTMLButtonElement;
    expect(button).toBeTruthy();
    button.click();
    http.expectOne({ method: 'POST', url: `/api/ui/procedures/${id4}/workpaper` }).flush({ value: id2 });
    await f.whenStable();
    expect(navigate).toHaveBeenCalledWith(['/app/audit/workpapers', id2]);
    http.expectOne(`/api/ui/engagements/${id1}/fieldwork`).flush({ ...fieldworkPayload, procedures: [
      { ...fieldworkPayload.procedures[0], workpaperId: id2 },
    ] });
  });

  it('re-reads the scoped association before retrying an uncertain create/open', async () => {
    const f = render(planPayload);
    const http = TestBed.inject(HttpTestingController);
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);
    const host = f.nativeElement as HTMLElement;
    const opening = vi.spyOn(f.componentInstance, 'openWorkpaper');
    (Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent?.includes('Create WORKING workpaper')) as HTMLButtonElement).click();
    expect(opening).toHaveBeenCalledOnce();
    http.expectOne({ method: 'POST', url: `/api/ui/procedures/${id4}/workpaper` }).flush({ message: 'Unknown' }, { status: 503, statusText: 'Unavailable' });
    // Let the HTTP wrapper and its caller consume the response before flushing
    // the association check. Waiting for Angular stability first can wait on that request.
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne(`/api/ui/engagements/${id1}/fieldwork`).flush(fieldworkPayload);
    await opening.mock.results[0].value;
    f.detectChanges();
    const retry = Array.from(host.querySelectorAll('button')).find((candidate) => candidate.textContent?.includes('Recheck, then retry')) as HTMLButtonElement;
    expect(retry).toBeTruthy();
    expect(f.componentInstance.workpaperUncertainProcedureId()).toBe(id4);
    expect(f.componentInstance.workpaperBusy()).toBe(false);
    const retrying = f.componentInstance.recoverWorkpaper(fieldworkPayload.procedures[0]);
    http.expectOne(`/api/ui/engagements/${id1}/fieldwork`).flush(fieldworkPayload);
    await Promise.resolve();
    await Promise.resolve();
    http.expectOne({ method: 'POST', url: `/api/ui/procedures/${id4}/workpaper` }).flush({ value: id2 });
    await retrying;
    expect(navigate).toHaveBeenCalledWith(['/app/audit/workpapers', id2]);
    http.expectOne(`/api/ui/engagements/${id1}/fieldwork`).flush({ ...fieldworkPayload, procedures: [
      { ...fieldworkPayload.procedures[0], workpaperId: id2 },
    ] });
  });

  it('shows only applicable procedures linked to the exact risk and distinguishes missing links', () => {
    const procedure = fieldworkPayload.procedures[0]!;
    const f = render({ ...planPayload, routing: [...planPayload.routing, { ...planPayload.routing[0], riskId: id2, area: 'Cash', partnerCleared: true, identified: true }] },
      { ...fieldworkPayload, procedures: [
        { ...procedure, riskId: id3 },
        { ...procedure, id: id1, sourceProcedureId: 'EXCLUDED', applicabilityStatus: 'NOT_APPLICABLE', riskId: id2 },
        { ...procedure, id: id2, sourceProcedureId: 'UNLINKED' },
      ] });
    const risk = (area: string) => (f.nativeElement as HTMLElement).querySelector('[data-risk="' + area + '"]')!.textContent;
    expect(risk('Revenue')).toContain('AWP-01-01');
    expect(risk('Revenue')).toContain('Inspect revenue evidence');
    expect(risk('Revenue')).not.toContain('UNLINKED');
    expect(risk('Cash')).not.toContain('AWP-01-01');
    expect(risk('Cash')).not.toContain('EXCLUDED');
    expect(risk('Cash')).toContain('Partner reviewed (name unavailable)');
    expect(risk('Cash')).toContain('Review procedure risk links');
    expect(risk('Cash')).toContain('No applicable procedure is linked to this significant risk');
  });

  it('distinguishes a proposed or approved reviewer from prior clearance and execution', () => {
    const base = { ...planPayload.routing[0]!, partnerCleared: true, partnerName: 'Prior Partner', ownerName: 'Manager' };
    const f = render({ ...planPayload, routing: [
      { ...base, responsibleReviewer: { name: 'New Partner', approved: false } },
      { ...base, area: 'Cash', riskId: id2, responsibleReviewer: { name: 'Current Partner', approved: true } },
      { ...base, area: 'Receivables', riskId: id1 },
    ] });
    const risk = (area: string) => (f.nativeElement as HTMLElement).querySelector('[data-risk="' + area + '"]')!.textContent;
    expect(risk('Revenue')).toContain('Proposed reviewer · New Partner');
    expect(risk('Revenue')).toContain('Partner reviewed (Prior Partner)');
    expect(risk('Cash')).toContain('Reviewer in the last approved plan · Current Partner');
    expect(risk('Receivables')).toContain('independent engagement Partner');
    expect(risk('Receivables')).not.toContain('Proposed reviewer');
  });

  it('keeps protected procedure edits and never requests fieldwork after a denied plan refresh', () => {
    const f = render(planPayload);
    const http = TestBed.inject(HttpTestingController);
    const button = Array.from((f.nativeElement as HTMLElement).querySelectorAll('button'))
      .find(b => b.textContent?.trim() === 'Refresh plan')!;
    vi.spyOn(f.componentInstance, 'confirmNavigation').mockReturnValueOnce(false);
    button.click();
    f.detectChanges();
    http.expectNone(`/api/ui/engagements/${id1}/audit-plan`);
    expect(f.componentInstance.fieldwork.data()?.procedures).toHaveLength(1);
    button.click();
    f.detectChanges();
    http.expectOne(`/api/ui/engagements/${id1}/audit-plan`).flush({}, { status: 403, statusText: 'Forbidden' });
    f.detectChanges();
    http.expectNone(`/api/ui/engagements/${id1}/fieldwork`);
    expect(f.componentInstance.fieldwork.data()).toBeNull();
  });

  it('replaces old risk links on explicit refresh and clears coverage if access changes', () => {
    const linked = { ...fieldworkPayload.procedures[0]!, riskId: id3 };
    const f = render(planPayload, { ...fieldworkPayload, procedures: [linked] });
    const http = TestBed.inject(HttpTestingController);
    const host = f.nativeElement as HTMLElement;
    const risk = () => host.querySelector('[data-risk="Revenue"]')?.textContent;
    const refresh = () => {
      Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Refresh plan')!.click();
      f.detectChanges();
      http.expectNone(`/api/ui/engagements/${id1}/fieldwork`);
      http.expectOne(`/api/ui/engagements/${id1}/audit-plan`).flush(planPayload);
      f.detectChanges();
      expect(risk()).not.toContain('AWP-01-01');
      expect(risk()).not.toContain('WF-03-01');
      return http.expectOne(`/api/ui/engagements/${id1}/fieldwork`);
    };
    expect(risk()).toContain('AWP-01-01');
    refresh().flush({ ...fieldworkPayload, procedures: [], workprogramProcedures: [{ ...linked, sourceProcedureId: 'WF-03-01' }] });
    f.detectChanges();
    expect(risk()).toContain('WF-03-01');
    refresh().flush({}, { status: 403, statusText: 'Forbidden' });
    f.detectChanges();
    expect(host.textContent).toContain('Procedure links are unavailable');
    expect(risk()).not.toContain('No applicable procedure is linked');
    expect(risk()).not.toContain('WF-03-01');
  });

  it('shows linked workprogram coverage without offering a retained working paper for it', () => {
    const native = { ...fieldworkPayload.procedures[0]!, sourceProcedureId: 'WF-03-01', riskId: id3 };
    const f = render(planPayload, { ...fieldworkPayload, procedures: [], workprogramProcedures: [native] });
    const element = f.nativeElement as HTMLElement;
    expect(element.querySelector('[data-risk="Revenue"]')?.textContent).toContain('WF-03-01');
    expect(element.querySelector('[aria-label="Authorized procedures and working papers"]')?.textContent).not.toContain('WF-03-01');
  });

  it('keeps the response on its own risk and flags a missing significant response independently of links', () => {
    const row = planPayload.routing[0]!;
    const f = render({ ...planPayload, routing: [
      { ...row, response: 'Trace receipts <b>before close</b>' },
      { ...row, area: 'Cash', riskId: id2, response: null },
      { ...row, area: 'Other', riskId: id1, significanceDecision: 'NORMAL' },
    ] });
    const risk = (area: string) => (f.nativeElement as HTMLElement).querySelector('[data-risk="' + area + '"]')!;
    expect(risk('Revenue').textContent).toContain('Trace receipts <b>before close</b>');
    expect(risk('Revenue').querySelector('b')).toBeNull();
    expect(risk('Cash').textContent).not.toContain('Trace receipts');
    expect(risk('Cash').textContent).toContain('No planned response is recorded');
    expect(risk('Other').textContent).not.toContain('No planned response is recorded');
  });

  it.each([{ engagementId: id2 }, { canManageFieldwork: false }])('does not infer risk coverage from unavailable fieldwork %o', change => {
    const f = render(planPayload, { ...fieldworkPayload, ...change, procedures: [{ ...fieldworkPayload.procedures[0], riskId: id3 }] });
    const page = (f.nativeElement as HTMLElement).textContent;
    expect(page).not.toContain('AWP-01-01');
    expect(page).not.toContain('No applicable procedure is linked');
    expect(page).toContain('Procedure links are unavailable');
  });

  it('does not offer workpaper creation when the procedure read lacks management authority', () => {
    const denied = render(planPayload, { ...fieldworkPayload, canManageFieldwork: false });
    expect((denied.nativeElement as HTMLElement).textContent).not.toContain('Create WORKING workpaper');
    TestBed.inject(HttpTestingController).expectNone((request) => request.method === 'POST' && request.url.includes('/workpaper'));
  });

  it.each([
    ['route', false], ['route', true], ['identity', false], ['identity', true], ['destroy', false],
  ] as const)('ignores a late workpaper response after %s changes (uncertain: %s)', async (change, uncertain) => {
    const f = render(planPayload);
    const http = TestBed.inject(HttpTestingController);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const opening = f.componentInstance.openWorkpaper(fieldworkPayload.procedures[0]);
    const pending = http.expectOne({ method: 'POST', url: `/api/ui/procedures/${id4}/workpaper` });
    if (change === 'destroy') f.destroy();
    else {
      if (change === 'identity') TestBed.inject(SessionService).current.update((actor) => ({ ...actor!, userId: id4 }));
      else (TestBed.inject(ActivatedRoute).paramMap as BehaviorSubject<ReturnType<typeof convertToParamMap>>)
        .next(convertToParamMap({ id: id2 }));
      f.detectChanges();
      const nextId = change === 'route' ? id2 : id1;
      http.expectOne(`/api/ui/engagements/${nextId}/audit-plan`).flush({ ...planPayload, engagementId: nextId });
      f.detectChanges();
      http.expectOne(`/api/ui/engagements/${nextId}/fieldwork`).flush({ ...fieldworkPayload, engagementId: nextId });
      f.detectChanges();
    }
    if (uncertain) pending.flush({ message: 'Lost reply' }, { status: 503, statusText: 'Unavailable' });
    else pending.flush({ value: id2 });
    await opening;
    expect(navigate).not.toHaveBeenCalled();
    expect(f.componentInstance.workpaperUncertainProcedureId()).toBeNull();
    http.expectNone((request) => request.url.endsWith('/fieldwork'));
  });

  it('shows the rounding form to a Manager, prefilled with the computed thresholds', async () => {
    const f = render({ ...planPayload, canApplyPracticalRounding: true });
    await f.whenStable();
    f.detectChanges();
    const host = f.nativeElement as HTMLElement;
    const pm = host.querySelector<HTMLInputElement>('input[name="roundPm"]');
    expect(pm?.labels?.[0]?.textContent?.trim()).toBe('Overall materiality');
    expect(host.querySelector<HTMLInputElement>('input[name="roundTe"]')?.labels?.[0]?.textContent?.trim()).toBe('Performance materiality');
    expect(host.querySelector<HTMLInputElement>('input[name="roundSad"]')?.labels?.[0]?.textContent?.trim()).toBe('Clearly trivial threshold');
    expect(host.textContent).not.toMatch(/\b(?:PM|TE|SAD)\b/);
    expect(pm).not.toBeNull();
    expect(pm?.value).toBe('100000.00');
    expect(host.querySelector<HTMLInputElement>('input[name="roundTe"]')?.value).toBe('75000.00');
    expect(host.querySelector<HTMLInputElement>('input[name="roundSad"]')?.value).toBe('5000.00');
    expect(host.querySelector('textarea[name="roundRationale"]')).not.toBeNull();
  });

  it('hides the rounding form when the server does not grant rounding', () => {
    const f = render({
      ...planPayload,
      latestCalculation: { ...planPayload.latestCalculation, state: 'APPROVED' },
    });
    expect((f.nativeElement as HTMLElement).querySelector('input[name="roundPm"]')).toBeNull();
  });

  it('shows the computed, effective and delta figures once a rounding is recorded', () => {
    const f = render(roundedPayload);
    const text = (f.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Effective (rounded)');
    expect(text).toContain('Rounded to the nearest thousand for presentation.');
    expect(text).toContain('-1.00%');
    expect(text).toContain('-1.33%');
    expect(text).toContain('Each effective threshold stays within ±5% of its computed value.');
  });
  it('does not guess a PBT rate, enforces exact policy endpoints, and does not change existing evidence', async () => {
    const payload = { ...planPayload, rateRanges: [
      { kind: 'PROFIT_BEFORE_TAX', minRatePercent: '5.000000', maxRatePercent: '10.000000' },
    ], materialitySource: { ...planPayload.materialitySource, options: [
      { kind: 'PROFIT_BEFORE_TAX', destinationCode: null, label: 'Profit before tax', amount: '100000.000000', lineCount: 5 },
    ] } };
    const f = render(payload, fieldworkPayload, id3);
    await f.whenStable(); f.detectChanges();
    const page = f.componentInstance, host = f.nativeElement as HTMLElement;
    const rate = host.querySelector<HTMLInputElement>('input[name="rate"]')!;
    const preview = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Preview materiality calculation'))!;
    const prepare = vi.spyOn(page.planning, 'prepare').mockResolvedValue();
    page.calc.rationale = 'Reviewed unadjusted profit benchmark';
    expect(rate.value).toBe('');
    expect(rate.getAttribute('aria-describedby')).toBe('benchmark-rate-guidance');
    expect(host.querySelector('#benchmark-rate-guidance')?.textContent).toContain('5.000000%–10.000000%');
    expect(preview.disabled).toBe(true);
    for (const value of ['', '4.999999', '10.000001', '5.0000001']) {
      rate.value = value; rate.dispatchEvent(new Event('input')); f.detectChanges();
      expect(preview.disabled).toBe(true);
      await page.calculate(page.plan.data()!);
    }
    expect(prepare).not.toHaveBeenCalled();
    for (const value of ['5.000000', '10.000000']) {
      rate.value = value; rate.dispatchEvent(new Event('input')); f.detectChanges();
      expect(rate.getAttribute('aria-invalid')).toBeNull();
      await page.calculate(page.plan.data()!);
      const fields = prepare.mock.calls.at(-1)?.[0]() as { calculate: { ratePercent: string } } | undefined;
      expect(fields?.calculate.ratePercent).toBe(value);
    }
    expect(prepare).toHaveBeenCalledTimes(2);
    host.querySelectorAll('button').forEach(button => {
      if (button.textContent?.includes('Add one-off profit adjustment')) button.click();
    });
    f.detectChanges();
    expect(page.calc.adjustments).toHaveLength(1);
    Object.assign(page.calc.adjustments[0], { description: 'One-time sale', amount: '-0.0000001', reason: 'Exclude disposal proceeds' });
    await page.calculate(page.plan.data()!);
    expect(prepare).toHaveBeenCalledTimes(2);
    page.calc.adjustments[0].amount = '-12.5';
    await page.calculate(page.plan.data()!);
    expect(prepare.mock.calls.at(-1)?.[0]()).toMatchObject({ calculate: { periodAdjustments: [
      { description: 'One-time sale', amount: '-12.500000', reason: 'Exclude disposal proceeds' },
    ] } });
    page.removeAdjustment(0);
    expect(page.calc.adjustments).toHaveLength(0);
    expect(page.plan.data()?.latestCalculation?.ratePercent).toBe('1.00');
    TestBed.inject(HttpTestingController).expectNone(r => r.method === 'POST');
  });

  it('keeps the existing in-range suggestion as advice and does not carry a rate or rationale to a different benchmark', async () => {
    const payload = { ...planPayload, rateRanges: [
      ...planPayload.rateRanges, { kind: 'PROFIT_BEFORE_TAX', minRatePercent: '5.000000', maxRatePercent: '10.000000' },
    ], materialitySource: { ...planPayload.materialitySource, options: [
      ...planPayload.materialitySource.options,
      { kind: 'PROFIT_BEFORE_TAX', destinationCode: null, label: 'Profit before tax', amount: '100000.000000', lineCount: 5 },
    ] } };
    const f = render(payload, fieldworkPayload, id3);
    await f.whenStable(); f.detectChanges();
    const page = f.componentInstance, host = f.nativeElement as HTMLElement;
    const rate = host.querySelector<HTMLInputElement>('input[name="rate"]')!;
    const select = host.querySelector<HTMLSelectElement>('select[name="option"]')!;
    expect(rate.value).toBe('1');
    expect(host.querySelector('#benchmark-rate-guidance')?.textContent).toContain('not an approved assessment');
    const editRate = (value: string) => { rate.value = value; rate.dispatchEvent(new Event('input')); f.detectChanges(); };
    editRate('');
    expect(rate.value).toBe('');
    editRate('1.25');
    page.calc.rationale = 'Revenue judgment';
    select.value = 'PROFIT_BEFORE_TAX|'; select.dispatchEvent(new Event('change'));
    f.detectChanges(); await f.whenStable(); f.detectChanges();
    expect(rate.value).toBe('');
    expect(page.calc.rationale).toBe('');
    expect(host.querySelector('#benchmark-rate-guidance')?.textContent).toContain('5.000000%–10.000000%');
  });

  it('binds reviewed materiality calculation to the selected mapping, dataset and digest', async () => {
    const f = render(planPayload, fieldworkPayload, id3);
    const page = f.componentInstance;
    page.calc.rationale = 'Reviewed exact reporting context';
    const prepare = vi.spyOn(page.planning, 'prepare').mockResolvedValue();
    await page.calculate(page.plan.data()!);
    const fields = prepare.mock.calls[0][0]() as { calculate: Record<string, unknown> };
    expect(fields.calculate).toMatchObject({ mappingId: id3, expectedDatasetId: id1, expectedMappingVersion: '1', expectedDatasetDigest: hash64 });
    expect(TestBed.inject(HttpTestingController).match(request => request.url.includes('/commands/state'))).toHaveLength(0);
  });

  it('hides prior materiality and clears review affordances when the selected reporting context changes', async () => {
    const secondMappingId = '55555555-5555-4555-8555-555555555555';
    const secondDatasetId = '66666666-6666-4666-8666-666666666666';
    const payload = { ...planPayload, canApplyPracticalRounding: true, materialityContexts: [
      ...planPayload.materialityContexts,
      { ...planPayload.materialityContexts[0], mappingId: secondMappingId, mappingVersion: 2, datasetId: secondDatasetId,
        periodId: id2, periodStart: '2025-01-01', periodEnd: '2025-12-31' },
    ] };
    const f = render(payload, fieldworkPayload, id3);
    const page = f.componentInstance, host = f.nativeElement as HTMLElement;
    expect(host.querySelector('dl[aria-label="Materiality thresholds"]')).not.toBeNull();
    expect(host.querySelector('input[name="roundPm"]')).not.toBeNull();
    expect(host.textContent).toContain('Standard commercial entity benchmark');
    page.calc.option = 'REVENUE|REV'; page.calc.rate = '1.25'; page.calc.rationale = 'Discard this context draft';
    page.round.pm = '99000'; page.round.te = '74000'; page.round.sad = '4950'; page.round.rationale = 'Discard stale rounding';
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    page.selectMaterialityContext(secondMappingId, page.plan.data()!);
    expect(navigate).toHaveBeenCalled();
    expect(page.calc.option).toBe(''); expect(page.calc.rate).toBeNull(); expect(page.calc.rationale).toBe('');
    expect(page.round.pm).toBe(''); expect(page.round.rationale).toBe('');
    (TestBed.inject(ActivatedRoute).queryParamMap as BehaviorSubject<ReturnType<typeof convertToParamMap>>)
      .next(convertToParamMap({ mappingId: secondMappingId }));
    f.detectChanges();
    const changedContext = TestBed.inject(HttpTestingController).expectOne(`/api/ui/engagements/${id1}/audit-plan?mappingId=${secondMappingId}`);
    expect(host.textContent).not.toContain('Standard commercial entity benchmark');
    changedContext.flush({ ...payload, materialitySource: { ...planPayload.materialitySource, mappingVersionId: secondMappingId, datasetId: secondDatasetId } });
    await f.whenStable(); f.detectChanges();
    TestBed.inject(HttpTestingController).expectNone(`/api/ui/engagements/${id1}/fieldwork`);
    expect(host.querySelector('dl[aria-label="Materiality thresholds"]')).toBeNull();
    expect(host.querySelector('input[name="roundPm"]')).toBeNull();
    expect(host.textContent).not.toContain('Standard commercial entity benchmark');
    expect(host.textContent).toContain('Materiality values from another reporting context are hidden.');
    expect(host.textContent).toContain('The retained materiality assessment is not for the selected reporting context and is hidden.');
  });
  it('clears populated routing/team and local routing inputs while reauthorizing a refused state read', async () => {
    const f = render(planPayload); await f.whenStable(); const page = f.componentInstance, http = TestBed.inject(HttpTestingController);
    const row = page.plan.data()!.routing[0], fields = page.input(row);
    // This test must reach the authorized state read; the display-only fixture uses legacy scores of four.
    Object.assign(fields, { likelihood: 3, magnitude: 3, rationale: 'Local routing draft', note: 'Local note' });
    const preparing = page.assess(row.riskId);
    http.expectOne(r => r.url.includes('/audit-plan/commands/state')).flush({ message: 'Access denied' }, { status: 403, statusText: 'Forbidden' });
    await preparing;
    expect(page.plan.data()).toBeNull(); expect(page.planning.preview()).toBeNull(); expect(page.planning.reviewed()).toBe(false);
    expect(page.input(row).rationale).toBe(''); expect(page.input(row).note).toBe('');
    http.expectOne(`/api/ui/engagements/${id1}/audit-plan`).flush({ message: 'Access denied' }, { status: 403, statusText: 'Forbidden' });
    await f.whenStable(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-risk]')).toBeNull(); expect(page.plan.data()).toBeNull();
    http.expectNone(r => r.method === 'POST');
  });
  for (const recover of [false, true]) it(`preserves an unchanged risk B draft after risk A ${recover ? 'receipt recovery' : 'execution'} reload`, async () => {
    const riskBId = '44444444-4444-4444-8444-444444444444';
    const rows = [planPayload.routing[0], { ...planPayload.routing[0], riskId: riskBId, area: 'Cash' }];
    const payload = { ...planPayload, routing: rows };
    const f = render(payload); await f.whenStable(); const page = f.componentInstance, http = TestBed.inject(HttpTestingController);
    const a = page.plan.data()!.routing[0], b = page.plan.data()!.routing[1];
    const draft = page.input(b); Object.assign(draft, { likelihood: 2, magnitude: 1, fraud: false, criticalEstimate: true,
      rationale: 'Exact B rationale', owner: id2, note: 'Exact B clearance draft' });
    const original = { ...draft }; Object.assign(page.input(a), { likelihood: 3, magnitude: 3, rationale: 'Assess A only' });
    const preparing = page.assess(a.riskId);
    const risk = { riskId: a.riskId, area: a.area, assertion: a.assertion, description: 'Risk A', drivers: 'Drivers', significanceDecision: 'SIGNIFICANT',
      response: 'Response', controlsConsidered: null, assessmentId: a.assessmentId, likelihood: 2, magnitude: 3, fraud: false, criticalEstimate: false,
      band: 'RED', assessmentRationale: 'Prior A', assessedByUserId: id2, clearanceId: null, clearedByUserId: null, clearanceNote: null,
      ownerAssignmentId: null, ownerUserId: null, ownerStaffingLevel: null };
    const state = { engagementId: id1, clientId: id2, action: 'ASSESS_RISK', reviewBasis: hash64, canProceed: true, blockers: [],
      source: null, materiality: null, risk, procedure: null, owners: [] };
    http.expectOne(r => r.url.includes('/commands/state')).flush(state);
    await Promise.resolve(); await Promise.resolve();
    const request = http.expectOne(r => r.url.endsWith('/commands/preview'));
    const preview = { requestId: request.request.body.requestId, requestHash: hash64, reviewBasis: hash64, canonicalInput: request.request.body.fields,
      state, summary: 'Assess A', materialityOutcome: null, riskBandOutcome: 'RED' };
    request.flush({ value: preview }); await preparing; page.planning.reviewed.set(true);
    const recorded = { id: riskBId, actorId: id3, actorEpoch: '1', engagementId: id1, clientId: id2,
      requestId: preview.requestId, requestHash: hash64, reviewBasis: hash64, action: 'ASSESS_RISK', createdAt: '2026-10-16T00:00:00Z', preview,
      result: { resultId: riskBId, risk: { ...risk, assessmentId: riskBId }, materiality: null, procedure: null, summary: 'A recorded' } };
    const executing = page.planning.execute();
    const action = http.expectOne(r => r.url.endsWith('/commands/actions'));
    if (recover) action.flush({}, { status: 503, statusText: 'Lost response' }); else action.flush({ value: recorded });
    await executing;
    if (recover) {
      const recovering = page.planning.reconcile('ASSESS_RISK');
      http.expectOne(r => r.url.includes('/commands/state')).flush(state); await Promise.resolve(); await Promise.resolve();
      http.expectOne(r => r.url.includes('/commands/receipts/')).flush({ found: true, receipt: recorded }); await recovering;
    }
    http.expectOne(`/api/ui/engagements/${id1}/audit-plan`).flush({ ...payload, routing: [{ ...rows[0], assessmentId: riskBId }, rows[1]] });
    await f.whenStable(); f.detectChanges();
    const refreshed = page.plan.data()!.routing;
    expect(page.input(refreshed[1])).toBe(draft); expect({ ...page.input(refreshed[1]) }).toEqual(original);
    expect(page.input(refreshed[0]).rationale).toBe(''); expect(page.planning.uncertain()).toBe(false);
  });
  it('routes all seven planning controls to reviewed preparation, never a legacy write', async () => {
    const f = render({ ...planPayload, materiality: { ...planPayload.materiality, preparedByUserId: id1 }, canApplyPracticalRounding: true });
    await f.whenStable(); const page = f.componentInstance;
    const prepared = vi.spyOn(page.planning, 'prepare').mockResolvedValue();
    page.calc.rationale = 'Benchmark review'; await page.calculate(page.plan.data()!);
    page.round.rationale = 'Practical rounding'; await page.applyRounding(page.plan.data()!.latestCalculation!);
    await page.approveMateriality(id2);
    Object.assign(page.risk, { area: 'Revenue', assertion: 'Cutoff', description: 'Risk', drivers: 'Drivers', response: 'Response' }); await page.recordRisk();
    const row = page.plan.data()!.routing[0], fields = page.input(row);
    fields.rationale = 'Band rationale'; await page.assess(row.riskId);
    fields.owner = page.plan.data()!.team[0].userId; await page.assign(row.riskId);
    fields.note = 'Independent clearance'; await page.clear(row.riskId);
    expect(prepared.mock.calls.map(call => (call[0]() as { action: string }).action)).toEqual([
      'CALCULATE_MATERIALITY', 'ROUND_MATERIALITY', 'APPROVE_MATERIALITY', 'CREATE_RISK', 'ASSESS_RISK', 'ASSIGN_RISK_OWNER', 'CLEAR_RISK']);
    const assigned = prepared.mock.calls[5][0]() as { assignRiskOwner: { expectedAssessmentId: string } };
    expect(assigned.assignRiskOwner.expectedAssessmentId).toBe(row.assessmentId);
    TestBed.inject(HttpTestingController).expectNone(r => r.method === 'POST');
  });
  it('accepts canonical six-place rounding defaults without truncating nonzero precision', async () => {
    const f = render({ ...planPayload, canApplyPracticalRounding: true }); await f.whenStable();
    const page = f.componentInstance;
    const prepared = vi.spyOn(page.planning, 'prepare').mockResolvedValue();
    Object.assign(page.round, { pm: '100000.000000', te: '75000.000000', sad: '5000.000000', rationale: 'Keep exact computed values' });
    await page.applyRounding(page.plan.data()!.latestCalculation!);
    const fields = prepared.mock.calls[0][0]() as { round: { planningMateriality: string | null; tolerableError: string; sadThreshold: string } };
    expect(fields.round).toMatchObject({ planningMateriality: '100000', tolerableError: '75000', sadThreshold: '5000' });
    page.round.pm = '100000.000001'; await page.applyRounding(page.plan.data()!.latestCalculation!);
    const invalid = prepared.mock.calls[1][0]() as { round: { planningMateriality: string | null } };
    expect(invalid.round.planningMateriality).toBeNull();
    TestBed.inject(HttpTestingController).expectNone(r => r.method === 'POST');
  });
  it('keeps rounding drafts across refresh of the same assessment but resets review assent', async () => {
    const f = render({ ...planPayload, canApplyPracticalRounding: true }); await f.whenStable();
    f.componentInstance.round.pm = '99000'; f.componentInstance.round.rationale = 'Edited draft'; f.componentInstance.planning.reviewed.set(true);
    f.componentInstance.plan.reload(); TestBed.inject(HttpTestingController).expectOne(`/api/ui/engagements/${id1}/audit-plan`).flush({ ...planPayload, canApplyPracticalRounding: true }); await f.whenStable();
    expect(f.componentInstance.round.pm).toBe('99000'); expect(f.componentInstance.round.rationale).toBe('Edited draft'); expect(f.componentInstance.planning.reviewed()).toBe(false);
  });
  it('refuses stale, self-approved and ungranted rounding without preparing a write', async () => {
    const f = render({ ...planPayload, canApplyPracticalRounding: false }); await f.whenStable(); const page = f.componentInstance;
    const prepared = vi.spyOn(page.planning, 'prepare').mockResolvedValue();
    await page.applyRounding(page.plan.data()!.latestCalculation!); await page.approveMateriality(id2);
    await page.approveMateriality(id1); await page.assess(id1); expect(prepared).not.toHaveBeenCalled();
  });

  it('previews calculated dates and displays warnings plus the required override before save', async () => {
    const f = render(planPayload);
    const page = f.componentInstance;
    page.milestone = { cutoff: '2027-04-30', fieldwork: '2027-01-07', draft: '2027-04-26', finalReport: '2027-04-28', adjustment: 'Compressed to meet statutory cutoff', override: '' };
    const preparing = page.previewMilestones();
    const request = TestBed.inject(HttpTestingController).expectOne({
      method: 'POST', url: `/api/ui/engagements/${id1}/milestones/calculate`,
    });
    expect(request.request.body).toEqual({
      statutoryFilingCutoff: '2027-04-30', fieldworkStartDate: '2027-01-07', draftReportDate: '2027-04-26', finalReportDate: '2027-04-28',
      adjustmentReason: 'Compressed to meet statutory cutoff', warningOverrideReason: null,
    });
    request.flush({ value: {
      periodEnd: '2026-12-31', statutoryFilingCutoff: '2027-04-30', fieldworkStartDate: '2027-01-07',
      draftReportDate: '2027-04-26', finalReportDate: '2027-04-28', archiveDeadlineDate: '2027-06-27',
      hasAdjustments: true,
      warnings: ['Compressed review window: 2 days between draft report and final report (recommended minimum 7 days).'],
      warningOverrideRequired: true,
      notes: ['The statutory filing cutoff 2027-04-30 falls on a Friday, outside the Sunday to Thursday working week. The nearest earlier working day is 2027-04-29.',
        '1 open task(s) are due after the proposed final report date. Their due dates are not moved; reschedule them if needed.'],
    } });
    await preparing;
    f.detectChanges();

    const host = f.nativeElement as HTMLElement;
    expect(host.textContent).toContain('Calculated schedule preview');
    expect(host.textContent).toContain('2027-06-27');
    expect(host.textContent).toContain('Compressed review window: 2 days');
    expect(host.textContent).toContain('A documented manager or partner override reason is required');
    expect(host.textContent).toContain('dates are not moved automatically');
    expect(host.textContent).toContain('2027-04-30 falls on a Friday');
    expect(host.textContent).toContain('1 open task(s) are due after the proposed final report date');
    expect(host.textContent).toContain('an adjustment reason is required');
    expect(host.textContent).toContain('Warning override reason (required if warnings triggered)');
    expect(host.textContent).toContain('Save milestone schedule');
  });

  it('invalidates the preview when a schedule input changes', async () => {
    const f = render(planPayload);
    const page = f.componentInstance;
    page.milestone = { cutoff: '2027-04-30', fieldwork: '', draft: '', finalReport: '', adjustment: '', override: '' };
    const preparing = page.previewMilestones();
    TestBed.inject(HttpTestingController).expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/milestones/calculate` })
      .flush({ value: {
        periodEnd: '2026-12-31', statutoryFilingCutoff: '2027-04-30', fieldworkStartDate: '2027-01-07',
        draftReportDate: '2027-03-13', finalReportDate: '2027-04-15', archiveDeadlineDate: '2027-06-14',
        hasAdjustments: false, warnings: [], warningOverrideRequired: false,
      } });
    await preparing;
    f.detectChanges();
    expect(page.milestonePreview()).not.toBeNull();

    const cutoff = (f.nativeElement as HTMLElement).querySelector('input[name="mc"]') as HTMLInputElement;
    cutoff.value = '2027-05-01';
    cutoff.dispatchEvent(new Event('input'));
    f.detectChanges();

    expect(page.milestone.cutoff).toBe('2027-05-01');
    expect(page.milestonePreview()).toBeNull();
    expect((f.nativeElement as HTMLElement).textContent).not.toContain('Calculated schedule preview');
  });

  it('clears the milestone draft and ignores an old preview when the engagement changes', async () => {
    const f = render(planPayload);
    const page = f.componentInstance;
    const http = TestBed.inject(HttpTestingController);
    page.milestone = { cutoff: '2027-04-30', fieldwork: '', draft: '', finalReport: '', adjustment: 'Old engagement', override: '' };
    const preparing = page.previewMilestones();
    const pending = http.expectOne({ method: 'POST', url: `/api/ui/engagements/${id1}/milestones/calculate` });
    (TestBed.inject(ActivatedRoute).paramMap as BehaviorSubject<ReturnType<typeof convertToParamMap>>)
      .next(convertToParamMap({ id: id2 }));
    f.detectChanges();
    http.expectOne(`/api/ui/engagements/${id2}/audit-plan`).flush({ ...planPayload, engagementId: id2 });
    f.detectChanges();
    http.expectOne(`/api/ui/engagements/${id2}/fieldwork`).flush({ ...fieldworkPayload, engagementId: id2 });
    f.detectChanges();
    pending.flush({ value: {
      periodEnd: '2026-12-31', statutoryFilingCutoff: '2027-04-30', fieldworkStartDate: '2027-01-07',
      draftReportDate: '2027-03-13', finalReportDate: '2027-04-15', archiveDeadlineDate: '2027-06-14',
      hasAdjustments: false, warnings: [], warningOverrideRequired: false,
    } });
    await preparing;
    expect(Object.values(page.milestone).every((value) => value === '')).toBe(true);
    expect(page.milestonePreview()).toBeNull();
    expect(page.milestonePreviewBusy()).toBe(false);
  });

});
