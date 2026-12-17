import { arr,bool,guid,obj,nullable,oneOf,sha256,str } from '../../core/decode';
import { decodeReviewPointSnapshot,decodeReviewPointCommandState } from './review-point-command-contracts';

export const nativeReviewPointMarker=(v:unknown,p:string):true=>{if(v!==true)throw new Error(p+': native review point scope unavailable');return true;};
const revision=oneOf('1');
const fields=obj({significant:bool,comment:str(4000)});
export const decodeSupplementalReviewPointSnapshot=(v:unknown,p:string)=>{
  const point=decodeReviewPointSnapshot(v,p);
  if(point.targetKind!=='workpaper'||point.targetRevision!=='1'||!point.comment.trim())
    throw new Error(p+': expected exact supplemental workpaper point');
  return point;
};
const listShape=obj({nativeSupplementalReviewPointsOnly:nativeReviewPointMarker,workpaperId:guid,engagementId:guid,targetRevision:revision,
  canRaise:bool,items:arr(decodeSupplementalReviewPointSnapshot,100)});
export const decodeSupplementalReviewPoints=(v:unknown,p:string)=>{
  const list=listShape(v,p);
  if(new Set(list.items.map(item=>item.reviewPointId)).size!==list.items.length||
    list.items.some(item=>item.targetId!==list.workpaperId||item.engagementId!==list.engagementId))throw new Error(p+': inconsistent review point origin');
  return list;
};
const previewShape=obj({requestId:guid,requestHash:sha256,reviewBasis:sha256,workpaperId:guid,engagementId:guid,targetRevision:revision,fields,
  canProceed:nativeReviewPointMarker,blockers:arr(str(1000),10)});
export const decodeSupplementalRaisePreview=(v:unknown,p:string)=>{
  const proof=previewShape(v,p);
  if(proof.blockers.length||!proof.fields.comment.trim())throw new Error(p+': reviewed point unavailable');
  return proof;
};
export const decodeSupplementalRaiseReceipt=obj({requestId:guid,requestHash:sha256,reviewPoint:decodeSupplementalReviewPointSnapshot});
export const decodeSupplementalRaiseLookup=obj({found:bool,receipt:nullable(decodeSupplementalRaiseReceipt)});
export const decodeSupplementalDispositionState=(v:unknown,p:string)=>{
  obj({nativeSupplementalReviewPointsOnly:nativeReviewPointMarker,reviewPoint:decodeSupplementalReviewPointSnapshot})(v,p);
  return decodeReviewPointCommandState(v,p);
};
