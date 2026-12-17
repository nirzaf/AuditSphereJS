import { DecodeError } from '../../core/decode';
import {
  decodeBankReconciliationCommandRecord, decodeBankReconciliationCommandState,
} from './fieldwork-contracts';

export const bankGuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const bankSha = /^[a-f0-9]{64}$/;
export const bankF6 = /^-?(?:0|[1-9][0-9]{0,12})\.[0-9]{6}$/;
export const bankDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

export function bankObject(raw: unknown, path: string): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new DecodeError(`${path}: object required`);
  return raw as Record<string, unknown>;
}
export function bankString(raw: unknown, pattern: RegExp, path: string): string {
  if (typeof raw !== 'string' || !pattern.test(raw)) throw new DecodeError(`${path}: invalid value`);
  return raw;
}
export async function readBankStatement(file: File): Promise<{ statementCsvBase64: string; statementDigest: string }> {
  if (file.size < 1 || file.size > 256 * 1024 || !/\.csv$/i.test(file.name))
    throw new Error('Choose one CSV file no larger than 256 KiB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length !== file.size || bytes.some(byte => byte !== 10 && byte !== 13 && (byte < 32 || byte > 126)))
    throw new Error('Use the supported plain ASCII CSV format without a byte-order mark.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let octets = '';
  for (let index = 0; index < bytes.length; index += 8192)
    octets += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return {
    statementCsvBase64: btoa(octets),
    statementDigest: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join(''),
  };
}

import { arr, bool, guid, instant, nat, nullable, obj, oneOf, str, type Decoder } from '../../core/decode';

export function bankSubset(raw: unknown, path: string): void {
  const r = bankObject(raw, path);
  if (r['nativeBankReconciliationOnly'] !== true || r['openingVerified'] !== false ||
      r['statementExternallyVerified'] !== false || r['bankConfirmationEligible'] !== false || r['currency'] !== 'QAR')
    throw new DecodeError(`${path}: closing-controls-only disclosure required`);
}
const f6: Decoder<string> = (raw, p) => bankString(raw, bankF6, p);
const d: Decoder<string> = (raw, p) => bankString(raw, bankDate, p);
const h: Decoder<string> = (raw, p) => bankString(raw, bankSha, p);
const scheduleAction = oneOf('PREPARE_LEDGER', 'PREPARE_STATEMENT', 'APPROVE');
const status = oneOf('DRAFT', 'APPROVED');
const epoch: Decoder<string> = (raw, p) => bankString(raw, /^(?:0|[1-9][0-9]{0,18})$/, p);
const signedValue = (amount: string) => BigInt(amount.replace('.', ''));
const rows = arr(obj({
  sourceRowId: str(200), stableItemId: str(200), sourceReference: str(300), documentDate: d,
  sourceDate: d, sourceDateKind: oneOf('LEDGER_POSTING_DATE', 'STATEMENT_VALUE_DATE'),
  description: str(1000), signedAmount: f6,
}), 1000);
export function bankSchedule(raw: unknown, path: string, preview: boolean) {
  const schedule = obj({
    scheduleId: (value, p) => preview && value === null ? null : guid(value, p),
    kind: oneOf('BANK_LEDGER', 'BANK_STATEMENT'), periodId: guid, accountCode: str(100), asOfDate: d,
    currency: oneOf('QAR'), sourceDigest: h, signedControlTotal: f6, rows, status, canApprove: (v, p) => preview && v === undefined ? false : bool(v, p),
    declaredOpening: nullable(f6), declaredClosing: nullable(f6), statementDigest: nullable(h),
  })(raw, path);
  if (!schedule.accountCode || !schedule.rows.length || schedule.rows.some(row => !row.sourceRowId.trim() ||
      !row.stableItemId.trim() || !row.sourceReference.trim() || row.sourceDate !== row.documentDate ||
      row.sourceDate > schedule.asOfDate ||
      row.sourceDateKind !== (schedule.kind === 'BANK_LEDGER' ? 'LEDGER_POSTING_DATE' : 'STATEMENT_VALUE_DATE')) ||
      new Set(schedule.rows.map(row => row.stableItemId)).size !== schedule.rows.length ||
      schedule.status === 'APPROVED' && schedule.canApprove)
    throw new DecodeError(`${path}: invalid source rows or approval state`);
  const sum = schedule.rows.reduce((total, row) => total + signedValue(row.signedAmount), 0n);
  if (schedule.kind === 'BANK_LEDGER'
    ? schedule.declaredOpening !== null || schedule.declaredClosing !== null || schedule.statementDigest !== null ||
      sum !== signedValue(schedule.signedControlTotal)
    : schedule.declaredOpening === null || schedule.declaredClosing === null || !schedule.statementDigest ||
      schedule.declaredClosing !== schedule.signedControlTotal ||
      sum !== signedValue(schedule.declaredClosing) - signedValue(schedule.declaredOpening))
    throw new DecodeError(`${path}: invalid signed closing-control arithmetic`);
  return schedule;
}
export function bankScheduleWorkspace(raw: unknown, path: string) {
  bankSubset(raw, path);
  const result = obj({
    engagementId: guid, canPrepare: bool, canApprove: bool,
    eligiblePeriods: arr(obj({ periodId: guid, asOfDate: d, accounts: arr(obj({ accountCode: str(100), accountName: str(200) }), 500) }), 50),
    schedules: arr((value, p) => bankSchedule(value, p, false), 100),
  })(raw, path);
  if (new Set(result.schedules.map(s => s.scheduleId)).size !== result.schedules.length ||
      new Set(result.eligiblePeriods.map(s => s.periodId)).size !== result.eligiblePeriods.length ||
      result.eligiblePeriods.some(p => new Set(p.accounts.map(a => a.accountCode)).size !== p.accounts.length))
    throw new DecodeError(`${path}: duplicate source choice`);
  return result;
}
export function bankSchedulePreview(raw: unknown, path: string) {
  bankSubset(raw, path);
  const p = obj({ action: scheduleAction, requestId: guid, engagementId: guid, reviewBasis: h, requestHash: h,
    fields: bankObject, schedule: (v, at) => bankSchedule(v, at, true), canProceed: bool })(raw, path);
  if (!p.canProceed || p.schedule.status !== 'DRAFT' || (p.action !== 'APPROVE') !== (p.schedule.scheduleId === null) ||
      Object.hasOwn(p.fields, 'statementCsvBase64'))
    throw new DecodeError(`${path}: no exact reviewed schedule preview`);
  return p;
}
export function bankScheduleReceipt(raw: unknown, path: string) {
  bankSubset(raw, path);
  const r = obj({ id: guid, actorUserId: guid, actorEpoch: epoch, action: scheduleAction, requestId: guid, engagementId: guid,
    scheduleId: guid, reviewBasis: h, requestHash: h, sourceDigest: h, status })(raw, path);
  if ((r.action === 'APPROVE') !== (r.status === 'APPROVED')) throw new DecodeError(`${path}: receipt stage mismatch`);
  return r;
}

export function bankReceiptLookup<T>(decoder: Decoder<T>): Decoder<T | null> {
  return (value, path) => {
    const row = bankObject(value, path);
    if (row['found'] === false && row['receipt'] === null) return null;
    if (row['found'] === true && row['receipt']) return decoder(row['receipt'], path + '.receipt');
    throw new DecodeError(`${path}: invalid receipt lookup`);
  };
}


const boundSource = obj({
  id: guid, accountCode: str(100), periodId: guid,
  reconciliationItems: arr(obj({
    stableItemId: str(200), itemType: oneOf('LEDGER', 'STATEMENT'), signedAmount: f6,
    description: str(1000), sourceReference: str(500), evidenceReference: str(2000), sourceScheduleId: guid,
    proposedJournalId: (value, p) => {
      if (value !== null) throw new DecodeError(`${p}: no proposed journal supported`);
      return null;
    },
  }), 500),
});
const zero = '0.000000';
function checkClosingTotals(v: { currency: string; ledgerBalance: string; statementBalance: string;
  timingItemTotal: string; proposedCorrectionTotal: string; residual: string }, path: string) {
  if (v.currency !== 'QAR' || !bankF6.test(v.ledgerBalance) || !bankF6.test(v.statementBalance) ||
      v.ledgerBalance !== v.statementBalance || v.timingItemTotal !== zero || v.proposedCorrectionTotal !== zero || v.residual !== zero)
    throw new DecodeError(`${path}: equal exact closing controls required, without adjustments`);
}
function checkClosingRecord(v: NonNullable<ReturnType<typeof decodeBankReconciliationCommandState>['record']>, path: string) {
  checkClosingTotals(v, path);
  if (v.procedureId !== null || v.ledgerScheduleId === v.statementScheduleId || !['RECONCILED', 'APPROVED'].includes(v.status) ||
      v.items.length < 2 || new Set(v.items.map(i => i.stableItemId)).size !== v.items.length ||
      !v.items.some(i => i.itemType === 'LEDGER' && i.sourceScheduleId === v.ledgerScheduleId) ||
      !v.items.some(i => i.itemType === 'STATEMENT' && i.sourceScheduleId === v.statementScheduleId) ||
      v.items.some(i => !bankF6.test(i.signedAmount) || i.currency !== v.currency || i.proposedJournalId !== null ||
        (i.itemType === 'LEDGER' ? i.sourceScheduleId !== v.ledgerScheduleId :
          i.itemType === 'STATEMENT' ? i.sourceScheduleId !== v.statementScheduleId : true)) ||
      v.items.filter(i => i.itemType === 'LEDGER').reduce((sum, i) => sum + signedValue(i.signedAmount), 0n) !== signedValue(v.ledgerBalance) ||
      (v.status === 'APPROVED' ? !v.reviewedByUserId || !v.reviewedAt || v.createdByUserId === v.reviewedByUserId
        : v.reviewedByUserId !== null || v.reviewedAt !== null))
    throw new DecodeError(`${path}: invalid restricted closing control record`);
}
export function bankReconciliationState(raw: unknown, path: string) {
  bankSubset(raw, path);
  const decoded = decodeBankReconciliationCommandState(raw, path);
  const extra = obj({ canInspectReconciliations: bool, sources: arr(boundSource, 200) })(raw, path);
  if (extra.sources.length !== decoded.sources.length || new Set(extra.sources.map(s => s.id)).size !== extra.sources.length ||
      (decoded.record && decoded.record.engagementId !== decoded.engagementId))
    throw new DecodeError(`${path}: invalid closing control scope`);
  const sources = decoded.sources.map((source, i) => {
    const patch = extra.sources[i], items = patch.reconciliationItems;
    if (patch.id !== source.id || source.currency !== 'QAR' || source.status !== 'APPROVED' ||
        !source.asOfDate || source.inputGeneration !== decoded.expectedGeneration || !items.length ||
        new Set(items.map(i => i.stableItemId)).size !== items.length ||
        items.some(i => i.sourceScheduleId !== source.id ||
          i.itemType !== (source.scheduleType === 'BANK_LEDGER' ? 'LEDGER' : 'STATEMENT')) || !patch.accountCode.trim() ||
        (source.scheduleType === 'BANK_LEDGER' && (!bankF6.test(source.signedControlTotal) ||
          items.reduce((sum, i) => sum + signedValue(i.signedAmount), 0n) !== signedValue(source.signedControlTotal))))
      throw new DecodeError(`${path}: invalid closing control source`);
    return { ...source, ...patch };
  });
  if (decoded.record) checkClosingRecord(decoded.record, path);
  return { ...decoded, ...extra, sources };
}

const sourceFacts = { currency: oneOf('QAR'), ledgerBalance: f6, statementBalance: f6, timingItemTotal: f6,
  proposedCorrectionTotal: f6, residual: f6 };
const reconciliationStatus = oneOf('RECONCILED', 'APPROVED');
const reconciliationAction = oneOf('CREATE', 'REVIEW');
const commandPreview = obj({ requestId: guid, action: reconciliationAction, requestHash: h, reviewBasis: h,
  expectedGeneration: epoch, canProceed: bool, blockers: arr(str(300), 50), currentRecord: nullable(decodeBankReconciliationCommandRecord), calculated: nullable(obj({ ...sourceFacts, bankReconciliationId: nullable(guid), status: reconciliationStatus })), summary: str(1000) });
const inspectionRow = obj({ ...sourceFacts, id: guid, procedureId: nullable(guid), status: reconciliationStatus,
  asOfDate: d, inputGeneration: epoch, generationState: oneOf('CURRENT'), conclusion: nullable(str(4000)),
  createdByUserId: guid, createdAt: instant, reviewedByUserId: nullable(guid), reviewedAt: nullable(instant) });
const inspectedSchedule = obj({ id: guid, scheduleType: oneOf('BANK_LEDGER', 'BANK_STATEMENT'), currency: oneOf('QAR'),
  status: oneOf('APPROVED'), generationState: oneOf('CURRENT'), inputGeneration: epoch, sourceHash: h, acceptedSourceHash: h,
  signedControlTotal: f6, glControlTotal: nullable(f6), sourceImportBatchId: nullable(guid), acceptedSourceDecisionId: nullable(guid) });
const inspectedItem = obj({ id: guid, stableItemId: str(200), itemType: oneOf('LEDGER', 'STATEMENT'), signedAmount: f6,
  currency: oneOf('QAR'), description: str(250), sourceReference: str(200), evidenceReference: str(300),
  sourceScheduleId: guid, proposedJournalId: nullable(guid) });

function requireInspectionPage(page: {offset:number;limit:number;total:number}, rows: number, max: number, at: string) {
  if (page.limit < 1 || page.limit > max || rows !== Math.min(page.limit, Math.max(0,page.total-page.offset)))
    throw new DecodeError(at + ': inconsistent inspection page');
}

export function bankReconciliationPreview(raw: unknown, path: string) {
  bankSubset(raw, path);
  const preview = commandPreview(raw, path);
  if (preview.currentRecord) checkClosingRecord(preview.currentRecord, path);
  if (preview.calculated) checkClosingTotals(preview.calculated, path);
  if (!preview.calculated || (preview.action === 'CREATE'
      ? preview.calculated.bankReconciliationId !== null || preview.currentRecord !== null || preview.calculated.status !== 'RECONCILED'
      : !preview.currentRecord || preview.calculated.bankReconciliationId !== preview.currentRecord.id ||
        preview.currentRecord.status !== 'RECONCILED' || preview.calculated.status !== 'APPROVED' ||
        preview.calculated.ledgerBalance !== preview.currentRecord.ledgerBalance ||
        preview.calculated.statementBalance !== preview.currentRecord.statementBalance ||
        preview.calculated.residual !== preview.currentRecord.residual))
    throw new DecodeError(path + ': invalid source reconciliation identity');
  return preview;
}
export function bankReconciliationReceipt(raw: unknown, path: string) {
  bankSubset(raw, path);
  const receipt = obj({ id: guid, clientId: guid, engagementId: guid, bankReconciliationId: guid, actorId: guid,
    actorEpoch: epoch, requestId: guid, requestHash: h, reviewBasis: h, action: reconciliationAction, createdAt: instant,
    preview: bankReconciliationPreview,
    result: decodeBankReconciliationCommandRecord,
  })(raw, path);
  checkClosingRecord(receipt.result, path);
  const { result, preview }=receipt;
  const calc=preview.calculated;
  if (!calc || result.inputGeneration!==preview.expectedGeneration || result.currency!==calc.currency ||
      result.ledgerBalance!==calc.ledgerBalance || result.statementBalance!==calc.statementBalance ||
      result.residual!==calc.residual || result.timingItemTotal!==calc.timingItemTotal || result.proposedCorrectionTotal!==calc.proposedCorrectionTotal ||
      (receipt.action==='REVIEW' && (!preview.currentRecord || result.id!==preview.currentRecord.id ||
       result.createdByUserId!==preview.currentRecord.createdByUserId || result.asOfDate!==preview.currentRecord.asOfDate ||
       result.ledgerScheduleId!==preview.currentRecord.ledgerScheduleId || result.statementScheduleId!==preview.currentRecord.statementScheduleId ||
       JSON.stringify(result.items)!==JSON.stringify(preview.currentRecord.items))))
    throw new DecodeError(path+': retained comparison differs from exact reviewed proof');
  if (receipt.bankReconciliationId !== receipt.result.id || receipt.engagementId !== receipt.result.engagementId ||
      receipt.clientId !== receipt.result.clientId || receipt.preview.requestId !== receipt.requestId ||
      receipt.preview.requestHash !== receipt.requestHash || receipt.preview.reviewBasis !== receipt.reviewBasis ||
      receipt.preview.action !== receipt.action || !receipt.preview.canProceed || receipt.preview.blockers.length !== 0 ||
      receipt.result.status !== (receipt.action === 'CREATE' ? 'RECONCILED' : 'APPROVED'))
    throw new DecodeError(`${path}: invalid restricted actor receipt`);
  return receipt;
}
export function closingReconciliationPage(raw: unknown, path: string) {
  bankSubset(raw, path);
  const page = obj({ engagementId: guid, currentInputGeneration: epoch, offset: nat, limit: nat, total: nat,
    rows: arr(inspectionRow, 25) })(raw, path);
  requireInspectionPage(page, page.rows.length, 25, path);
  if (new Set(page.rows.map(row => row.id)).size !== page.rows.length) throw new DecodeError(path + ': duplicated record');
  for (const row of page.rows) {
    checkClosingTotals(row, path);
    if (row.procedureId !== null || row.inputGeneration !== page.currentInputGeneration ||
        row.status !== 'RECONCILED' && row.status !== 'APPROVED')
      throw new DecodeError(`${path}: unsupported closing records cannot be presented here`);
  }
  return page;
}
export function closingReconciliationDetail(raw: unknown, path: string) {
  bankSubset(raw, path);
  const v = obj({ engagementId: guid, currentInputGeneration: epoch, reconciliation: inspectionRow, ledgerScheduleId: guid,
    statementScheduleId: guid, ledgerSchedule: inspectedSchedule, statementSchedule: inspectedSchedule,
    offset: nat, limit: nat, total: nat, items: arr(inspectedItem, 100) })(raw, path);
  requireInspectionPage(v, v.items.length, 100, path);
  if (new Set(v.items.map(item => item.id)).size !== v.items.length) throw new DecodeError(path + ': duplicated item');
  checkClosingTotals(v.reconciliation, path);
  if (v.reconciliation.procedureId !== null || v.reconciliation.inputGeneration !== v.currentInputGeneration ||
      !['RECONCILED', 'APPROVED'].includes(v.reconciliation.status) || v.total < 2 || v.total > 1000 ||
      v.ledgerSchedule.scheduleType !== 'BANK_LEDGER' || v.statementSchedule.scheduleType !== 'BANK_STATEMENT' ||
      v.ledgerSchedule.id !== v.ledgerScheduleId || v.statementSchedule.id !== v.statementScheduleId ||
      v.ledgerScheduleId === v.statementScheduleId || v.ledgerSchedule.inputGeneration !== v.currentInputGeneration ||
      v.statementSchedule.inputGeneration !== v.currentInputGeneration ||
      v.ledgerSchedule.signedControlTotal !== v.reconciliation.ledgerBalance ||
      v.statementSchedule.signedControlTotal !== v.reconciliation.statementBalance ||
      v.ledgerSchedule.glControlTotal !== v.reconciliation.ledgerBalance || v.statementSchedule.glControlTotal !== null ||
      !v.ledgerSchedule.sourceImportBatchId || !v.ledgerSchedule.acceptedSourceDecisionId ||
      v.statementSchedule.sourceImportBatchId !== null || v.statementSchedule.acceptedSourceDecisionId !== null ||
      v.items.some(i => !bankF6.test(i.signedAmount) || i.currency !== v.reconciliation.currency || i.proposedJournalId !== null ||
        (i.itemType === 'LEDGER' ? i.sourceScheduleId !== v.ledgerScheduleId :
          i.itemType === 'STATEMENT' ? i.sourceScheduleId !== v.statementScheduleId : true)))
    throw new DecodeError(`${path}: exact control sources required`);
  return v;
}
