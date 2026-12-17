import { arr,bool,guid,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
export const yes:Decoder<true>=(v,p)=>{if(v!==true)throw new Error(p+': unknown difference cohort');return true;};
export const currency:Decoder<string>=(v,p)=>{
 const s=str(3)(v,p);if(!/^[A-Z]{3}$/.test(s))throw new Error(p+': invalid currency');return s;
};
export const exactF6:Decoder<string>=(v,p)=>{
 const s=str(21)(v,p);if(!/^-?(?:0|[1-9]\d{0,12})\.\d{6}$/.test(s)||s==='-0.000000')throw new Error(p+': invalid fixed-six signed amount');return s;
};
const signedAmount:Decoder<string>=(v,p)=>{
 const s=exactF6(v,p);if(s==='0.000000')throw new Error(p+': amount must be nonzero');return s;
};
export const code:Decoder<string>=(v,p)=>{
 const s=str(80)(v,p);if(s!==s.trim()||!/^[A-Z0-9_ -]+$/.test(s))throw new Error(p+': invalid recorded code');return s;
};
export function nonblank(max:number):Decoder<string>{
 return (v,p)=>{const s=str(max)(v,p);if(!s.trim()||s!==s.trim())throw new Error(p+': missing text');return s;};
}
export const declareFields=obj({accountArea:code,differenceType:code,description:nonblank(4000),amount:signedAmount,currency,qualitativeConcerns:nullable(nonblank(4000))});
export const evaluateFields=obj({differenceId:guid,evaluation:nonblank(4000)});
export const ratifyFields=obj({materialityAssessmentId:guid,rationale:nonblank(4000)});
export const differenceAction=oneOf('DECLARE','EVALUATE','RATIFY_MATERIALITY');
export const differenceRevision=oneOf('0','1','2');
export const differenceStatus=oneOf('RECORDED','EVALUATED','MATERIALITY_RATIFIED');
export const differenceRow=obj({id:guid,accountArea:code,differenceType:code,description:nonblank(4000),
 amount:signedAmount,currency,qualitativeConcerns:nullable(nonblank(4000)),evaluation:nullable(nonblank(4000)),
 revision:oneOf('1','2'),status:oneOf('RECORDED','EVALUATED'),canEvaluate:bool});
export const differencePlanning=obj({materialityAssessmentId:guid,canRatify:bool,ratificationId:nullable(guid)});
const read=obj({nativeUncorrectedOnly:yes,nativeAggregateAvailable:(v:unknown)=>v===true,engagementId:guid,currency,canDeclare:bool,planning:nullable(differencePlanning),items:arr(differenceRow,500)});
export function differenceRead(v:unknown,p:string){
 const x=read(v,p);
 if(new Set(x.items.map(i=>i.id)).size!==x.items.length||x.items.some(i=>i.currency!==x.currency||
    (i.revision==='2')!==(i.status==='EVALUATED')||(i.evaluation!==null)!==(i.revision==='2')||i.canEvaluate&&i.revision!=='1')||
    x.planning?.canRatify&&x.planning.ratificationId!==null)throw new Error(p+': inconsistent uncorrected difference lineage');
 return x;
}
export const differencePreview=obj({requestId:guid,engagementId:guid,action:differenceAction,expectedRevision:differenceRevision,
 requestHash:sha256,reviewBasis:sha256,fields:(v:unknown)=>v,canProceed:yes,blockers:arr(str(500),10)});
export const differenceReceipt=obj({requestId:guid,engagementId:guid,eventId:guid,differenceId:nullable(guid),action:differenceAction,revision:differenceRevision,
 requestHash:sha256,reviewBasis:sha256,status:differenceStatus});
export function differenceLookup(v:unknown,p:string){
 const r=obj({found:bool,receipt:nullable(differenceReceipt)})(v,p);
 if(r.found!==!!r.receipt)throw new Error(p+': mismatched receipt');return r;
}
export type DifferenceAction=ReturnType<typeof differenceAction>;
export type DifferenceRow=ReturnType<typeof differenceRow>;
export type DifferenceRead=ReturnType<typeof differenceRead>;
