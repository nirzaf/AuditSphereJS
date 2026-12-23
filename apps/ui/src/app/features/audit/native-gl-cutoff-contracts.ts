import { arr, bool, DecodeError, guid, instant, nat, nullable, obj, oneOf, sha256, str, type Decoder } from '../../core/decode';

export const glCutAction = oneOf('PREPARE_SCHEDULE', 'APPROVE_SCHEDULE', 'SAMPLE', 'REVIEW_SELECTION', 'RECORD_CUTOFF');
export type GlCutAction = ReturnType<typeof glCutAction>;
const isoDate: Decoder<string> = (raw, p) => {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw) ||
      Number.isNaN(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 10) !== raw)
    throw new DecodeError(p + ': valid calendar date required');
  return raw;
};
const fixed: Decoder<string> = (raw, p) => {
  if (typeof raw !== 'string' || !/^-?(?:0|[1-9]\d{0,12})\.\d{6}$/.test(raw) || raw === '-0.000000')
    throw new DecodeError(p + ': exact signed amount required');
  return raw;
};
export function glUnits(raw: string): bigint {
  const integer = BigInt(fixed(raw, 'GL amount').replace('.', ''));
  return integer < 0n ? -integer : integer;
}
const trueOnly: Decoder<true> = (raw, p) => {
  if (raw !== true) throw new DecodeError(p + ': explicit supported cohort required');
  return true;
};
const falseOnly: Decoder<false> = (raw, p) => {
  if (raw !== false) throw new DecodeError(p + ': unsupported claims must be false');
  return false;
};
const markers = { nativeGlCutOffOnly: trueOnly, documentArtifactVerified: falseOnly, shippingEvidenceAvailable: falseOnly,
  balancesReconciled: falseOnly, cutOffClearanceAvailable: falseOnly };
const direction = oneOf('BEFORE_PERIOD_END', 'AFTER_PERIOD_END');
const revisionOne: Decoder<1> = (raw, p) => {
  if (raw !== 1) throw new DecodeError(p + ': first recorded revision required');
  return 1;
};
const cutOffAck = obj({ cutOffTestId: guid, selectionItemId: guid, periodEndIndicator: direction, isCutOffException: bool, revision: revisionOne });
export function glCutAck(raw: unknown, p: string) {
  obj(markers)(raw, p);
  return cutOffAck(raw, p);
}
const dates = { periodEndDate: isoDate, transactionDate: isoDate, documentDate: isoDate };
const rowShape = { sourceRowId: guid, journalId: guid, stableRowId: str(200), postingDate: isoDate, documentDate: isoDate,
  signedAmount: fixed, evidenceReference: str(500) };
const row = obj(rowShape);
const choices = obj({ periodId: guid, accountCode: str(100), accountName: str(200), asOfDate: isoDate });
const maybePermission: Decoder<boolean> = (v,p) => v === undefined ? false : bool(v,p);
function requireRows<T extends {sourceRowId:string; stableRowId:string; evidenceReference:string}>(rows: T[], path: string) {
  if (rows.some(r => !r.stableRowId.trim() || !r.evidenceReference.trim()) ||
      new Set(rows.map(r => r.sourceRowId)).size !== rows.length || new Set(rows.map(r => r.stableRowId)).size !== rows.length)
    throw new DecodeError(path + ': exact retained source identities required');
}
function schedule(raw: unknown, p: string, preview: boolean) {
  const x = obj({ scheduleId: preview ? nullable(guid) : guid, status: oneOf('DRAFT', 'APPROVED'), sourceDigest: sha256, periodId: guid,
    accountCode: str(100), asOfDate: isoDate, currency: oneOf('QAR'), populationCount: nat, rows: arr(row, 500), canApprove: maybePermission })(raw, p);
  requireRows(x.rows, p);
  if (!x.rows.length || x.rows.length !== x.populationCount || x.rows.some(r => r.postingDate > x.asOfDate) || !x.accountCode.trim())
    throw new DecodeError(p + ': exact current GL source population required');
  return x;
}
function selection(raw: unknown, p: string, preview: boolean) {
  const x = obj({ selectionId: preview ? nullable(guid) : guid, scheduleId: guid, procedureId: guid, status: oneOf('SUBMITTED', 'REVIEWED'),
    sourceDigest: sha256, selectedCount: nat, canReview: maybePermission, tolerableMisstatement: nullable(str(32)),
    items: arr(obj({ ...rowShape, ...dates, evidenceReferences:arr(str(500),1), selectionItemId: preview ? nullable(guid) : guid, canRecordCutOff: maybePermission, cutOff: nullable(cutOffAck) }), 500),
  })(raw,p);
  requireRows(x.items, p);
  if (x.selectedCount !== x.items.length ||
      new Set(x.items.filter(i => i.selectionItemId).map(i => i.selectionItemId)).size !== x.items.filter(i => i.selectionItemId).length ||
      x.items.some(i => i.transactionDate !== i.postingDate || i.evidenceReferences.length !== 1 ||
        i.evidenceReferences[0] !== i.evidenceReference || i.transactionDate > i.periodEndDate ||
        i.canRecordCutOff && (x.status !== 'REVIEWED' || !!i.cutOff) ||
        i.cutOff && (i.cutOff.selectionItemId !== i.selectionItemId || x.status !== 'REVIEWED' ||
          i.cutOff.periodEndIndicator !== 'BEFORE_PERIOD_END' || i.cutOff.isCutOffException !== (i.documentDate > i.periodEndDate))))
    throw new DecodeError(p + ': inconsistent retained GL selection');
  return x;
}
export function glCutState(raw: unknown, p: string) {
  const x = obj({ ...markers, engagementId: guid, canPrepare: bool, canReview: bool, eligibleSources: arr(choices, 100),
    schedules: arr((v, at) => schedule(v, at, false), 100), procedures: arr(obj({procedureId:guid,title:str(250),code:str(80)}), 100),
    selections: arr((v, at) => selection(v, at, false), 100) })(raw,p);
  for (const keys of [x.eligibleSources.map(s => s.periodId + '/' + s.accountCode), x.schedules.map(s => s.scheduleId),
    x.procedures.map(s => s.procedureId), x.selections.map(s => s.selectionId)])
    if (new Set(keys).size !== keys.length) throw new DecodeError(p + ': duplicate scoped identity');
  for (const sel of x.selections) {
    const src = x.schedules.find(s => s.scheduleId === sel.scheduleId);
    if (!src || src.status !== 'APPROVED' || src.sourceDigest !== sel.sourceDigest ||
        sel.items.some(item => item.periodEndDate !== src.asOfDate || !src.rows.some(r => Object.entries(r).every(([key,value]) => value === item[key as keyof typeof r]))))
      throw new DecodeError(p + ': sampled items do not match the approved retained schedule');
  }
  return x;
}
const fields: Decoder<Record<string, unknown>> = (v,p) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new DecodeError(p + ': exact command fields expected');
  return v as Record<string,unknown>;
};
const cutoff = obj({ ...dates, selectionItemId: guid, periodEndIndicator: direction, isCutOffException: bool,
  evidenceReferences: arr(str(500), 1), revision: revisionOne });
export function glCutProof(raw: unknown, p: string) {
  const x = obj({ ...markers, engagementId: guid, action: glCutAction, requestId: guid, reviewBasis: sha256, requestHash: sha256,
    canProceed: trueOnly, fields, schedule: nullable((v, at) => schedule(v, at, true)),
    selection: nullable((v, at) => selection(v, at, true)), cutOff: nullable(cutoff) })(raw,p);
  if (x.cutOff) {
    const c = x.cutOff, bookedBefore = c.transactionDate <= c.periodEndDate;
    if (c.periodEndIndicator !== (bookedBefore ? 'BEFORE_PERIOD_END' : 'AFTER_PERIOD_END') ||
        c.isCutOffException !== (bookedBefore !== (c.documentDate <= c.periodEndDate)) ||
        c.evidenceReferences.length !== 1 || !c.evidenceReferences[0].trim())
      throw new DecodeError(p + ': wrong booked vs reported date result');
  }
  return x;
}
const status = oneOf('DRAFT', 'APPROVED', 'SUBMITTED', 'REVIEWED', 'RECORDED');
export const glCutReceipt = obj({ ...markers, id: guid, engagementId: guid, action: glCutAction, requestId: guid,
  actorUserId: guid, actorEpoch: (v,p) => { if (typeof v !== 'string' || !/^(?:0|[1-9]\d{0,18})$/.test(v)) throw new DecodeError(p+': current actor epoch required'); return v; }, reviewBasis: sha256, requestHash: sha256, sourceDigest: sha256, status,
  scheduleId: nullable(guid), selectionId: nullable(guid), selectionItemId: nullable(guid), cutOffTestId: nullable(guid), createdAt: instant });
export const glCutLookup = obj({ found: bool, receipt: nullable(glCutReceipt) });
