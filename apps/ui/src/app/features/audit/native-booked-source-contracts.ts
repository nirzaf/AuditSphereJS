import { arr, bool, date, DecodeError, guid, instant, nat, nullable, obj, oneOf, sha256, str, type Decoder } from '../../core/decode';

const marker: Decoder<true> = (value,path) => {
  if (value !== true) throw new DecodeError(path + ': exact source subset required');
  return true;
};
const prohibited: Decoder<false> = (value,path) => {
  if (value !== false) throw new DecodeError(path + ': unsupported verification/dispatch claim');
  return false;
};
const flags = { nativeZeroOpeningBookedSourceOnly:marker, openingVerified:prohibited,
  statementExternallyVerified:prohibited, canDispatch:prohibited };
const amount: Decoder<string> = (v,p) => {
  if (typeof v !== 'string' || !/^-?(?:0|[1-9][0-9]{0,12})\.[0-9]{6}$/.test(v) || v === '-0.000000')
    throw new DecodeError(p + ': exact signed amount required');
  return v;
};
const generation: Decoder<string> = (v,p) => {
  if (typeof v !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(v) || BigInt(v)>9223372036854775807n)
    throw new DecodeError(p + ': exact current generation required');
  return v;
};
const identity = { reconciliationId:guid, sourceAsOfDate:date, entityIdentifier:oneOf('HQ'), currency:oneOf('QAR'),
  ledgerScheduleId:guid, statementScheduleId:guid, inputGeneration:generation };
const candidateDecoder = obj({...identity,bookedAmount:amount,snapshotSha256:sha256});
export function nativeBookedCandidate(raw: unknown, p: string) {
  const v=candidateDecoder(raw,p);
  if(v.ledgerScheduleId===v.statementScheduleId) throw new DecodeError(p+': distinct retained schedule IDs required');
  return v;
}
const optionDecoder=obj({...identity,bookedAmount:nullable(amount),snapshotSha256:nullable(sha256),eligible:bool,blocker:nullable(str(4000))});
export function nativeBookedOption(raw:unknown,p:string) {
  const v=optionDecoder(raw,p);
  if(v.ledgerScheduleId===v.statementScheduleId || (v.eligible
    ? v.bookedAmount===null || !v.snapshotSha256 || v.blocker!==null
    : v.bookedAmount!==null || v.snapshotSha256!==null || !v.blocker?.trim()))
    throw new DecodeError(p+': unsafe or inconsistent current source projection');
  return v;
}
export function nativeBookedDetail(raw:unknown,p:string) {
  obj(flags)(raw,p);
  return nativeBookedOption(raw,p);
}
export function nativeBookedPage(raw:unknown,p:string) {
  const v=obj({...flags,engagementId:guid,page:nat,pageSize:nat,total:nat,sources:arr(nativeBookedOption,5)})(raw,p);
  if(v.pageSize!==5 || v.sources.length!==Math.min(5,Math.max(0,v.total-v.page*5)) ||
    new Set(v.sources.map(s=>s.reconciliationId)).size!==v.sources.length)
    throw new DecodeError(p+': inconsistent bounded booked-source page');
  return v;
}
export function nativeBookedState(raw:unknown,p:string) {
  const v=obj({...flags,engagementId:guid,canApprove:bool,canRead:bool,candidates:arr((v,at)=>{
    const canApprove=obj({canApprove:bool})(v,at).canApprove;
    return {...nativeBookedCandidate(v,at),canApprove};
  },100)})(raw,p);
  if(new Set(v.candidates.map(s=>s.reconciliationId)).size!==v.candidates.length ||
      !v.canApprove&&v.candidates.length!==0)
    throw new DecodeError(p+': invalid approval scope');
  return v;
}
export const nativeBookedPreview=obj({...flags,requestId:guid,engagementId:guid,reconciliationId:guid,reason:str(4000),
  reviewBasis:sha256,requestHash:sha256,canProceed:marker,candidate:nativeBookedCandidate});
export const nativeBookedReceipt=obj({...flags,id:guid,actorUserId:guid,actorEpoch:generation,requestId:guid,engagementId:guid,
  reconciliationId:guid,reviewBasis:sha256,requestHash:sha256,createdAt:instant});
export const nativeBookedLookup=obj({found:bool,receipt:nullable(nativeBookedReceipt)});

export function sameBookedCandidate(left:ReturnType<typeof nativeBookedCandidate>, right:ReturnType<typeof nativeBookedOption>) {
  return right.eligible && (['reconciliationId','sourceAsOfDate','entityIdentifier','currency','bookedAmount','snapshotSha256','inputGeneration',
    'ledgerScheduleId','statementScheduleId'] as const).every(key=>left[key]===right[key]);
}
