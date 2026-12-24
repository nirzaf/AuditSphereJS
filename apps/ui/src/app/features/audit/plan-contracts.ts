import { arr, bool, date, dec, guid, instant, int, nat, nullable, obj, oneOf, sha256, str, text } from '../../core/decode.js';

const materiality = obj({ id: guid, preparedByUserId: guid, benchmarkSource: text, benchmarkVersion: text, rationale: text, benchmarkAmount: dec, rateApplied: dec,
  overallMateriality: dec, performanceMateriality: dec, clearlyTrivialThreshold: dec, qualitativeConsiderations: nullable(text), status: text,
  approvedByUserId: nullable(guid), approvedAt: nullable(instant) });
export const source = obj({ mappingVersionId: guid, mappingVersion: nat, datasetId: guid, datasetDigest: sha256, currency: text,
  options: arr(obj({ kind: text, destinationCode: nullable(text), label: text, amount: nullable(dec), lineCount: nat }), 500),
  datasetRevision: nat, periodId: nullable(guid), bookId: nullable(guid), basis: nullable(text), legalEntityKey: text, periodStart: text, periodEnd: text });
const materialityContext = obj({ mappingId: guid, mappingVersion: nat, datasetId: guid, datasetRevision: nat,
  periodId: nullable(guid), bookId: nullable(guid), periodStart: text, periodEnd: text, basis: nullable(text), currency: text,
  legalEntityKey: text, datasetDigest: sha256, eligible: bool, blocker: nullable(text) });
const calculation = obj({ assessmentId: guid, state: text, route: text, benchmarkKind: text, destinationCode: nullable(text), benchmarkAmount: dec, currency: text,
  sourceLineCount: nat, mappingVersionNumber: nullable(nat), ratePercent: dec, performancePercent: dec, trivialPercent: dec, planningMateriality: dec,
  tolerableError: dec, sadThreshold: dec, policyVersion: text, mappingVersionId: nullable(guid), datasetId: nullable(guid), datasetDigest: nullable(sha256),
  rounding: nullable(obj({ decidedAt: instant, decidedByUserId: guid, rationale: text, adjustedPlanningMateriality: dec, adjustedTolerableError: dec,
    adjustedSadThreshold: dec, planningDeltaPercent: dec, tolerableDeltaPercent: dec, sadDeltaPercent: dec })) });
const routing = obj({ identified: (v: unknown, path: string) => v === undefined ? false : bool(v, path),
  responsibleReviewer: nullable(obj({ name: text, approved: bool })),
  accountCode: nullable(text), assessmentRationale: nullable(text), riskId: guid, area: text, response: nullable(text), assertion: text, significanceDecision: text, assessmentId: nullable(guid), assessedByUserId: nullable(guid), band: nullable(text), likelihood: nullable(int),
  magnitude: nullable(int), fraudRisk: bool, route: text, partnerReviewRequired: bool, partnerCleared: bool, partnerName: nullable(text), ownerName: nullable(text), ownerLevel: nullable(text),
  criticalEstimate: bool });
const fsliRow = obj({
  destinationCode: text, statementSection: text, auditArea: nullable(text), balance: dec, absoluteBalance: dec,
  currency: text, tolerableError: dec, planningMateriality: dec, band: text, criticalEstimate: bool,
  highInherentRisk: bool, significantRisk: bool, fraudRisk: bool, performerRole: text, reviewerRole: text, explanation: text
});
/** Older servers omit milestone notes; absence means none. */
const milestoneNotes = (value: unknown, path: string): string[] => value === undefined || value === null ? [] : arr(text, 50)(value, path);
const milestonePlan = obj({
  id: guid, engagementId: guid, periodEnd: text, statutoryFilingCutoff: text,
  fieldworkStartDate: text, draftReportDate: text, finalReportDate: text, archiveDeadlineDate: text,
  adjustmentReason: nullable(text), warningOverrideReason: nullable(text), warnings: arr(text, 50),
  revision: nat, scheduledByUserId: guid, scheduledAt: instant, canConfigure: bool, notes: milestoneNotes
});
export const calculatedMilestones = obj({
  periodEnd: date, statutoryFilingCutoff: date, fieldworkStartDate: date, draftReportDate: date,
  finalReportDate: date, archiveDeadlineDate: date, hasAdjustments: bool, warnings: arr(text, 50), warningOverrideRequired: bool,
  notes: milestoneNotes
});
export const workpaperProcedure = obj({ id: guid, sourceProcedureId: text, title: text, applicabilityStatus: text, status: text, riskId: nullable(guid), workpaperId: nullable(guid) });
export const workpaperFieldwork = obj({ engagementId: guid, canManageFieldwork: bool, procedures: arr(workpaperProcedure, 5000),
  workprogramProcedures: nullable(arr(workpaperProcedure, 5000)) });
function paperRevision(value: unknown, path: string) {
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n) return value;
  return nat(value, path);
}
export const decodeNativeFindingCreation = obj({ findingId: guid, findingType: text,
  corrected: (v: unknown, path: string) => { if (v !== false) throw new Error(path); return false; },
  status: (v: unknown, path: string) => { if (v !== 'OPEN') throw new Error(path); return 'OPEN'; } });
const currency = nullable((value: unknown, path: string) => {
  const code = text(value, path);
  if (!/^[A-Z]{3}$/.test(code)) throw new Error('Invalid currency at ' + path);
  return code;
});
const approvalScope = { currency, serviceProfileId: nullable(text), periodStart: nullable(date), periodEnd: nullable(date) };
const mandate = oneOf('ACCEPTED_LETTER', 'RECEIPTED_PROPOSAL');
const letterChannel = oneOf('EMAIL', 'SIGNED_LETTER', 'IN_PERSON', 'PHONE');
const acceptedProposal = obj({
  letter: obj({ amendedTerms: nullable(obj({ scope: str(10000), deliverables: str(10000), timeline: nullable(str(4000)),
    exclusions: nullable(str(10000)), dependencies: nullable(str(10000)) })), documentId: guid, letterSha256: sha256, amended: bool, authorizedAt: instant,
    dispatchedAt: instant, dispatchChannel: letterChannel, acceptedAt: instant, acceptanceChannel: letterChannel }),
  revision: str(19), serviceProfileId: str(100), scope: str(10000), deliverables: str(10000), exclusions: str(10000),
  timeline: str(4000), dependencies: str(10000),
});
const receiptedService = obj({ service: str(200), issuedAt: instant });
const mandateDetails = { receiptedService: nullable(receiptedService), acceptedProposal: nullable(acceptedProposal), signedPdfVerifiedAt: nullable(instant), receiptedProposalRevision: nullable(nat) };
function checkMandate(review: { receiptedService: ReturnType<typeof receiptedService> | null;
  acceptedProposal: ReturnType<typeof acceptedProposal> | null; mandate: string | null; signedPdfVerifiedAt: string | null; receiptedProposalRevision: number | null }) {
  const proposal = review.acceptedProposal;
  if (proposal && (review.mandate !== 'ACCEPTED_LETTER' || !/^[1-9][0-9]*$/.test(proposal.revision) ||
      !proposal.serviceProfileId.trim() || !proposal.scope.trim() || !proposal.deliverables.trim()))
    throw new Error('Invalid accepted proposal');
  if (proposal) {
    const letter = proposal.letter;
    if (letter.amendedTerms && (!letter.amended || !letter.amendedTerms.scope.trim() || !letter.amendedTerms.deliverables.trim()))
      throw new Error('Invalid amended engagement terms');
    const [authorized, dispatched, accepted] = [letter.authorizedAt, letter.dispatchedAt, letter.acceptedAt].map(Date.parse);
    if (!(authorized <= dispatched && dispatched <= accepted) ||
        (letter.acceptanceChannel === 'SIGNED_LETTER') !== !!review.signedPdfVerifiedAt ||
        (review.signedPdfVerifiedAt && Date.parse(review.signedPdfVerifiedAt) < accepted))
      throw new Error('Invalid engagement letter history');
  }
  if (review.receiptedService && (!review.mandate || !review.receiptedProposalRevision ||
      review.receiptedService.service.trim().length < 3 || !Number.isFinite(Date.parse(review.receiptedService.issuedAt))))
    throw new Error('Invalid receipted proposal service');
  if (review.receiptedProposalRevision === 0 || (review.signedPdfVerifiedAt !== null &&
      (review.mandate !== 'ACCEPTED_LETTER' || !Number.isFinite(Date.parse(review.signedPdfVerifiedAt)))))
    throw new Error('Invalid planning mandate');
}
const accountingBasis = nullable((value: unknown, path: string) => {
  const basis = str(50)(value, path);
  if (!basis.trim()) throw new Error(path);
  return basis;
});
const profileText = (limit: number) => (value: unknown, path: string) => {
  const item = str(limit)(value, path);
  if (!item.trim()) throw new Error(path);
  return item;
};
const reportingFields = {
  framework: profileText(100), edition: profileText(100), periodRule: profileText(200),
  accountingMethod: profileText(200), reviewHierarchy: profileText(200), templateFamily: profileText(200),
};
const profileFields = obj({ id: guid, approvalId: guid, revision: nat, currency: str(3), ...reportingFields });
const workspace = obj({
  engagementId: guid, periodStart: date, periodEnd: date, currency: str(3), expectedDigest: sha256,
  profile: nullable(obj({ ...reportingFields, revision: nat,
    status: oneOf('OUTDATED', 'REVIEWED', 'AWAITING_OTHER_REVIEWER', 'REVIEW_REQUIRED') })),
});
export function decodeReportingWorkspace(value: unknown, path: string) {
  const result = workspace(value, path);
  if (result.periodEnd < result.periodStart || !/^[A-Z]{3}$/.test(result.currency) || result.profile?.revision === 0 ||
      !Object.hasOwn(value as object, 'profile')) throw new Error(path);
  return result;
}
const reportingProfile = nullable((value: unknown, path: string) => {
  const profile = profileFields(value, path);
  if (!profile.revision || !/^[A-Z]{3}$/.test(profile.currency)) throw new Error('Invalid reporting profile at ' + path);
  return profile;
});
const planDetails = {
  workprogram: obj({ catalogCode: str(64), catalogVersion: nat, catalogSha256: sha256, adoptionVersion: nat, total: nat,
    libraries: arr(obj({ versionId: guid, digest: sha256, procedures: nat })) }),
  publication: nullable(nat),
  periodMappingVersion: (v: unknown, path: string) => v === undefined ? null : nullable(nat)(v, path),
  reviewedProcedures: nat, team: arr(obj({ name: text, role: text }), 500),
  fieldworkStart: date, draftReport: date, finalReport: date, filingCutoff: date,
};
const decodeDetails = obj(planDetails);
function checkDetails(details: ReturnType<typeof decodeDetails>, basis: string | null, path: string) {
  const program = details.workprogram;
  if (!program.catalogCode.trim() || !program.catalogVersion || !program.adoptionVersion ||
      program.total < details.reviewedProcedures || program.libraries.some(pin => !pin.procedures) ||
      new Set(program.libraries.map(pin => pin.versionId.toLowerCase())).size !== program.libraries.length ||
      program.libraries.reduce((count, pin) => count + pin.procedures, 0) > program.total)
    throw new Error('Invalid plan workprogram at ' + path);
  if ((details.publication === null) === (details.periodMappingVersion === null) ||
    (details.publication !== null && basis !== null) || details.periodMappingVersion === 0 || !details.reviewedProcedures ||
    details.team.length < 3 || details.team.some(member => !member.name.trim() || !member.role.trim()))
    throw new Error('Invalid plan details at ' + path);
}
const planSections = arr(oneOf('scope', 'reporting', 'terms', 'source', 'materiality', 'staffing', 'milestones', 'risks', 'procedures'), 9);
const rework = obj({ expectedVersion: nat, sections: nullable(planSections),
  withdrawsReport: (v: unknown, path: string) => v === undefined ? false : bool(v, path) });
const renewal = obj({
  currentPlan: nullable(decodeDetails),
  balanceCurrency: currency, reportingProfile, previousReportingProfile: reportingProfile,
  accountingBasis, previousAccountingBasis: accountingBasis,
  mandate: nullable(mandate), ...mandateDetails,
  expectedVersion: nat, expectedPlanDigest: sha256, ...approvalScope, previousScope: obj(approvalScope),
  sections: planSections,
});
const initialApproval = obj({
  currency, balanceCurrency: currency, reportingProfile,
  accountingBasis,
  expectedVersion: nat, expectedPlanDigest: sha256, serviceProfileId: nullable(text), periodStart: date, periodEnd: date, ...planDetails,
  mandate, ...mandateDetails,
});
function checkCurrencies(review: ReturnType<typeof initialApproval> | ReturnType<typeof renewal>, path: string) {
  if (!!review.currency !== !!review.balanceCurrency ||
      (review.currency && review.reportingProfile && review.reportingProfile.currency !== review.currency))
    throw new Error('Inconsistent plan currencies at ' + path);
}
const fieldwork = obj({ returnReason: nullable(text), renewed: bool, submission: nullable(obj({
  expectedVersion: nat, expectedPlanDigest: sha256, submissionVersion: nat, submittedProcedures: nat,
  pendingProgram: nullable(obj({ programCode: text, programVersion: nat })),
})) });
export const decodePlan = obj({
  fieldwork: nullable((value: unknown, path: string) => {
    const result = fieldwork(value, path);
    const { returnReason, renewed, submission } = result;
    if ((returnReason !== null && (!returnReason.trim() || returnReason.length > 500)) ||
      (!returnReason && (renewed || !submission)) ||
      (submission?.pendingProgram && (!submission.pendingProgram.programVersion ||
        !submission.pendingProgram.programCode.trim() || submission.pendingProgram.programCode.length > 80)) ||
      (submission && (!submission.expectedVersion || !submission.submissionVersion || !submission.submittedProcedures)))
      throw new Error('Invalid fieldwork review at ' + path);
    return result;
  }),
  rework: nullable((value: unknown, path: string) => {
    const review = rework(value, path);
    if (!review.expectedVersion || (review.sections && new Set(review.sections).size !== review.sections.length))
      throw new Error('Invalid rework details at ' + path);
    return review;
  }),
  reportingProfileAvailable: (v: unknown, path: string) => v === undefined ? false : bool(v, path),
  openItems: (value: unknown, path: string) => value === undefined ? [] : arr(str(2000), 100)(value, path),
  reportingBlocker: nullable(obj({
    revision: (value: unknown, path: string) => {
      const revision = nat(value, path);
      if (!revision) throw new Error(path);
      return revision;
    },
    reason: oneOf('INDEPENDENT_REVIEW', 'SCOPE_MISMATCH'),
  })),
  initialApproval: (value: unknown, path: string) => {
    if (value === undefined) return null;
    const review = initialApproval(value, path);
    checkMandate(review);
    checkCurrencies(review, path);
    checkDetails(review, review.accountingBasis, path);
    if (!review.expectedVersion || review.periodStart > review.periodEnd)
      throw new Error('Invalid initial plan at ' + path);
    return review;
  },
  renewal: (value: unknown, path: string) => {
    if (value === undefined) return null;
    const review = renewal(value, path);
    checkMandate(review);
    checkCurrencies(review, path);
    if (review.previousScope.currency && review.previousScope.currency !== review.currency && !review.sections.includes('scope'))
      throw new Error('Missing currency impact at ' + path);
    if (review.currentPlan) checkDetails(review.currentPlan, review.accountingBasis, path);
    if (review.previousReportingProfile && (!review.sections.includes('reporting') || !review.reportingProfile ||
      review.previousReportingProfile.revision >= review.reportingProfile.revision ||
      review.previousReportingProfile.id === review.reportingProfile.id ||
      review.previousReportingProfile.approvalId === review.reportingProfile.approvalId))
      throw new Error('Invalid previous reporting profile at ' + path);
    if (review.sections.includes('reporting') && !review.reportingProfile) throw new Error('Missing reporting profile at ' + path);
    if (!review.expectedVersion || !review.sections.length || new Set(review.sections).size !== review.sections.length)
      throw new Error('Invalid plan changes at ' + path);
    return review;
  },
  nativeInvestigations: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeVarianceInvestigations: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeQualitativeRisk: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeGoingConcern: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeManualResults: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeSupplementalProcedures: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeSharedPbcAvailable:(v:unknown)=>v===true,
  nativePhysicalCustody: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeDeclaredOnly: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  canRegisterPopulation: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  nativeManualFindings: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  canCreateFinding: (value: unknown, path: string) => value === undefined ? false : bool(value, path),
  canClearRisk: (value: unknown, path: string) => value === undefined ? null : bool(value, path),
  canAssessRisk: (value: unknown, path: string) => value === undefined ? null : bool(value, path),
  canCreateRisk: (value: unknown, path: string) => value === undefined ? null : bool(value, path),
  canCalculateMateriality: (value: unknown, path: string) => value === undefined ? null : bool(value, path),
  limitedPlanning: (value: unknown, path: string) => value === undefined ? false : bool(value, path), engagementId: guid, professionalWorkBlocked: bool, materiality: nullable(materiality), canApproveMateriality: bool,
  risks: arr(obj({ id: guid, accountArea: text, description: text, assertion: text, severity: text, status: text }), 2000),
  populations: arr(obj({ id: guid, purpose: text, assertion: text, rowCount: nat, monetaryControlTotal: dec, currency: text, status: text }), 2000),
  findings: arr(obj({ id: guid, findingType: text, status: text, monetaryAmount: nullable(dec) }), 2000),
  workpapers: arr(obj({ id: guid, index: text, title: text, status: text, revision: paperRevision }), 5000),
  materialitySource: nullable(source), materialitySourceMessage: nullable(text), materialityContexts: arr(materialityContext, 16), latestCalculation: nullable(calculation),
  rateRanges: arr(obj({ kind: text, minRatePercent: dec, maxRatePercent: dec }), 50), performanceMin: dec, performanceMax: dec, trivialMin: dec, trivialMax: dec,
  riskRuleVersion: text, routing: arr(routing, 2000),
  team: arr(obj({ assignmentId: guid, userId: guid, name: text, level: text, levelLabel: text, authorizationRole: text, certified: bool }), 500),
  canAssignOwners: bool, isPartner: bool, fsliStratification: arr(fsliRow, 5000),
  milestonePlan: nullable(milestonePlan), canApplyPracticalRounding: bool });

const unavailablePlan = obj({ engagementId: guid, auditPlanningAvailability: oneOf('UNAVAILABLE_FOR_SERVICE'),
  serviceRoute: text });

/** This small readback is intentionally not a plan and cannot carry professional controls or evidence. */
export function decodeAuditPlanRead(value: unknown, path: string) {
  if (typeof value === 'object' && value !== null && 'auditPlanningAvailability' in value) {
    const keys = Object.keys(value);
    const result = unavailablePlan(value, path);
    if (keys.length !== 3 || !result.serviceRoute.trim() || result.serviceRoute.length > 50 || result.serviceRoute === 'FinancialStatementAudit')
      throw new Error('Invalid audit planning availability at ' + path);
    return { kind: 'UNAVAILABLE' as const, ...result };
  }
  return { kind: 'PLAN' as const, plan: decodePlan(value, path) };
}

export function populationFixedSix(value: unknown, path: string): string {
  if (typeof value !== 'string' || !/^-?\d+\.\d{6}$/.test(value)) throw new Error('Invalid fixed-six population total at ' + path);
  return value;
}

export const decodeNativePopulationCreation = obj({ populationId: guid, purpose: text, rowCount: nat,
  monetaryControlTotal: populationFixedSix, status: oneOf('PENDING_APPROVAL') });
