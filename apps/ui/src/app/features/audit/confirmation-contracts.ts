import { arr,bool,date,dec,guid,instant,nat,nullable,obj,oneOf,sha256,str,token } from '../../core/decode';
export const confirmationStatus=oneOf('DRAFT','APPROVED','DISPATCHED','RESPONSE_RECEIVED','NO_RESPONSE','ALTERNATIVE_REQUIRED','CLOSED');
export const confirmationBookedSourcePin=obj({kind:oneOf('BANK_RECONCILIATION'),reconciliationId:guid,expectedSnapshotSha256:sha256});
export type ConfirmationBookedSourcePin=ReturnType<typeof confirmationBookedSourcePin>;
export const confirmationBankSourceOption=obj({reconciliationId:guid,sourceAsOfDate:date,entityIdentifier:str(500),currency:str(3),
  bookedAmount:nullable(dec),snapshotSha256:nullable(sha256),ledgerScheduleId:guid,statementScheduleId:guid,inputGeneration:str(40),
  eligible:bool,blocker:nullable(str(4000))});
export type ConfirmationBankSourceOption=ReturnType<typeof confirmationBankSourceOption>;
export const confirmationBankSourcePage=obj({engagementId:guid,page:nat,pageSize:nat,total:nat,sources:arr(confirmationBankSourceOption,5)});
export const confirmationBookedSource=obj({kind:oneOf('BANK_RECONCILIATION'),reconciliationId:guid,sourceAsOfDate:nullable(date),
  bookedAmount:nullable(dec),currency:nullable(str(3)),snapshotSha256:sha256,currentness:oneOf('CURRENT','STALE','UNAVAILABLE'),
  ledgerScheduleId:guid,statementScheduleId:guid,ledgerSourceHash:nullable(sha256),statementSourceHash:nullable(sha256),blocker:nullable(str(4000))});
export type ConfirmationBookedSource=ReturnType<typeof confirmationBookedSource>;
export const confirmationRow=obj({id:guid,areaCode:str(40),sourceRecordId:str(200),respondent:str(500),bookedAmount:dec,currency:str(3),confirmationDate:date,
  status:confirmationStatus,dispatchedAt:nullable(instant),monitoring:oneOf('CLOSED','RESPONSE_RECEIVED','ALTERNATIVE_PROCEDURES','ALTERNATIVE_PROCEDURES_DUE','FOLLOW_UP_DUE','AWAITING_RESPONSE','NOT_DISPATCHED'),critical:bool,criticalityRationale:nullable(str(4000)),ownerId:guid});
const legacyConfirmationPage=obj({engagementId:guid,page:nat,hasMore:bool,outstandingCritical:nat,createReviewToken:sha256,canPrepare:bool,canReview:bool,canSetCriticality:bool,items:arr(confirmationRow,25),areaCodes:arr(str(40),64)});
const legacyConfirmationDetail=obj({case:confirmationRow,reviewToken:sha256,contactValidationSource:str(2000),dispatchReference:nullable(str(4000)),preparedByMe:bool,
  responses:arr(obj({id:guid,revision:token,origin:str(4000),channel:str(4000),reference:str(4000),confirmedAmount:nullable(dec),differenceAmount:nullable(dec),authenticityAssessment:str(4000),decision:oneOf('AGREED','DIFFERENCE','NO_RESPONSE','ALTERNATIVE_REQUIRED'),receivedAt:instant,preparedByMe:bool,reviewerId:nullable(guid),reviewedAt:nullable(instant)}),100),
  alternatives:arr(obj({id:guid,purpose:str(4000),evidenceReferences:arr(str(1000),100),conclusion:str(4000),status:oneOf('SUBMITTED','REVIEWED'),preparedByMe:bool,reviewerId:nullable(guid),reviewedAt:nullable(instant)}),100),
  closure:nullable(obj({id:guid,conclusion:str(4000),evidenceSha256:sha256,closedByUserId:guid,closedAt:instant})),
  bookedSource:nullable(confirmationBookedSource)});
export const nativeConfirmationArea = oneOf('CASH_BANK', 'INVENTORY', 'INVESTMENTS', 'LEGAL', 'PAYABLES', 'RECEIVABLES');
/** R23-D05: the server marks these critical when the case is registered. */
const criticalAreas: readonly string[] = ['CASH_BANK', 'INVESTMENTS', 'LEGAL'];
export const criticalByDefault = (area: string): boolean => criticalAreas.includes(area);
const areaLabels: Readonly<Record<string, string>> = { CASH_BANK: 'Banks and facilities', INVENTORY: 'Inventory held by others', INVESTMENTS: 'Investments held by custodians',
  LEGAL: 'Lawyers', PAYABLES: 'Payables', RECEIVABLES: 'Receivables' };
export const confirmationAreaLabel = (area: string): string => Object.hasOwn(areaLabels, area) ? areaLabels[area] : area;
export function nativeConfirmationAmount(value: string): string | null {
  const trimmed = value.trim();
  return /^-?\d{1,13}(\.\d{1,6})?$/.test(trimmed) ? trimmed : null;
}
const exactDeclaredAmount = (raw: unknown, path: string): string => {
  const value = dec(raw, path);
  if (!/^-?\d{1,13}\.\d{6}$/.test(value)) throw new Error('Invalid retained confirmation amount at ' + path);
  return value;
};
const absentConfirmationField = (raw: unknown, path: string): null => {
  if (raw !== null) throw new Error('Unsupported pre-dispatch confirmation field at ' + path);
  return null;
};
const nativeConfirmationRow = obj({ id: guid, areaCode: nativeConfirmationArea, sourceRecordId: str(200), respondent: str(500),
  bookedAmount: exactDeclaredAmount, currency: str(3), confirmationDate: date, status: oneOf('DRAFT', 'APPROVED'),
  dispatchedAt: absentConfirmationField, monitoring: oneOf('NOT_DISPATCHED'), critical: bool, criticalityRationale: nullable(str(4000)), ownerId: guid });
const nativeRegisterRow = (raw: unknown, path: string) => {
  const row = nativeConfirmationRow(raw, path);
  const { outstanding } = obj({ outstanding: bool })(raw, path);
  if (!outstanding && row.status !== 'APPROVED') throw new Error('Unapproved confirmation cannot be resolved');
  return { ...row, outstanding };
};
const nativeConfirmationPage = obj({ engagementId: guid, page: nat, hasMore: bool, outstandingCritical: nat, createReviewToken: sha256, currency: str(3),
  canPrepare: bool, canReview: bool, canSetCriticality: bool, items: arr(nativeRegisterRow, 25), areaCodes: arr(nativeConfirmationArea, 6) });
const originalReceipt = obj({ documentVersionId: guid, sha256 });
const alternativeEvidence = obj({ procedure: str(2000), reference: str(500) });
const reminderEvidence = obj({ sentOn: date, channel: str(40), reference: str(500) });
const responseFields = {
  revision: nat,
  recordedAt: nullable(instant), preparerId: nullable(guid), reviewerId: nullable(guid),
  outcome: nullable(oneOf('PENDING_REVIEW','RETURNED_RELIABLE','DIFFERENCE_REVIEWED','RETURNED_UNRELIABLE','NO_RESPONSE','ALTERNATIVE_PROCEDURES_REVIEWED')),
  source: nullable(obj({ origin: oneOf('DIRECT','FORWARDED','NO_RESPONSE'), channel: str(40),
    reference: str(500), dispatchReference: str(500), assessment: str(2000), caseRevision: str(40),
    original: (value: unknown, path: string) => value === undefined ? undefined : originalReceipt(value, path),
    alternative: (value: unknown, path: string) => value === undefined ? undefined : alternativeEvidence(value, path),
    reminder: (value: unknown, path: string) => value === undefined ? undefined : reminderEvidence(value, path) })),
  confirmedAmount: nullable(exactDeclaredAmount), differenceAmount: nullable(exactDeclaredAmount), conclusion: nullable(str(2000)),
};
const assessment = obj({ ...responseFields, canPrepare: bool, canReview: bool,
  history: arr(obj(responseFields), 10), hasOlder: bool });
const nativeConfirmationDetail = obj({ assessment: nullable(assessment), case: nativeConfirmationRow, reviewToken: sha256, contactValidationSource: str(2000),
  dispatchReference: absentConfirmationField, preparedByMe: bool, responses: absentConfirmationField,
  alternatives: absentConfirmationField, closure: absentConfirmationField, bookedSource: absentConfirmationField,
  canApprove: bool, canSetCriticality: bool });
const hasNativeMarker = (raw: unknown): boolean => {
  if (typeof raw !== 'object' || raw === null || !('nativeManualPreDispatchOnly' in raw)) return false;
  if (raw['nativeManualPreDispatchOnly'] !== true) throw new Error('Invalid manual confirmation marker');
  return true;
};
export function confirmationPage(raw: unknown, path: string) {
  if (!hasNativeMarker(raw)) return { ...legacyConfirmationPage(raw, path), nativeManualPreDispatchOnly: false as const };
  const data = nativeConfirmationPage(raw, path);
  if (data.items.filter(item => item.critical && item.outstanding).length > data.outstandingCritical ||
      new Set(data.items.map(item => item.id)).size !== data.items.length ||
      new Set(data.areaCodes).size !== data.areaCodes.length || !/^[A-Z]{3}$/.test(data.currency) || data.items.some(item => item.currency !== data.currency))
    throw new Error('Invalid native confirmation register');
  return { ...data, nativeManualPreDispatchOnly: true as const };
}
export function confirmationDetail(raw: unknown, path: string) {
  if (!hasNativeMarker(raw)) return { ...legacyConfirmationDetail(raw, path), nativeManualPreDispatchOnly: false as const };
  const data = nativeConfirmationDetail(raw, path);
  if (!/^[A-Z]{3}$/.test(data.case.currency) || (data.canApprove && (data.preparedByMe || data.case.status !== 'DRAFT')) ||
      (data.canSetCriticality && data.case.critical && data.case.status === 'APPROVED'))
    throw new Error('Inconsistent native confirmation capabilities');
  const review = data.assessment;
  if (review && ((review.canPrepare || review.canReview) && data.case.status !== 'APPROVED' ||
      (review.hasOlder && review.history.length !== 10) ||
      review.history.some((entry, index) => !entry.revision || !entry.outcome || !entry.recordedAt || !entry.preparerId ||
        entry.preparerId === entry.reviewerId || entry.revision >= (review.history[index - 1]?.revision ?? review.revision)) ||
      (review.source?.original && review.source.origin === 'NO_RESPONSE') ||
      (review.source?.alternative && review.source.origin !== 'NO_RESPONSE') ||
      (review.canReview && (!review.source || review.reviewerId || (review.source.origin === 'NO_RESPONSE'
        ? data.case.critical || !review.source.alternative || review.outcome !== 'NO_RESPONSE'
        : review.outcome !== 'PENDING_REVIEW'))) ||
      (review.revision > 0 && (!review.recordedAt || !review.preparerId)) ||
      (review.reviewerId !== null && review.reviewerId === review.preparerId) ||
      (review.revision === 0) !== (review.outcome === null))) throw new Error('Inconsistent response assessment');
  return { ...data, nativeManualPreDispatchOnly: true as const };
}
export const confirmationPrepared = obj({ confirmationCaseId: guid, status: oneOf('DRAFT') });
const fixedBatchTotal = (raw: unknown, path: string): string => {
  const value = dec(raw, path);
  if (!/^-?\d{1,15}\.\d{6}$/.test(value)) throw new Error('Invalid confirmation batch total at ' + path);
  return value;
};
export const confirmationBatchPrepared = obj({ areaCode: nativeConfirmationArea, createdCount: nat, totalBookedAmount: fixedBatchTotal,
  cases: arr(confirmationPrepared, 100) });
export type ConfirmationDetail=ReturnType<typeof confirmationDetail>;
/** A no-response observation is not a respondent's reviewed substantive response. */
export function substantiveResponse(d:ConfirmationDetail):boolean {const r=d.responses?.[0];return !!r?.reviewerId&&['AGREED','DIFFERENCE'].includes(r.decision);}

export function confirmationAmount(value:string):string|null {const v=value.trim();return /^-?\d{1,14}(\.\d{1,6})?$/.test(v)?v:null;}
