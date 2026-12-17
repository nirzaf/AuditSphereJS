import { arr,bool,date,guid,instant,nullable,obj,oneOf,sha256,str,type Decoder } from '../../core/decode';
export const delegationSummary:Decoder<string>=(v,p)=>{
  const s=str(500)(v,p);
  if(!s||s!==s.trim()||/[\u0000-\u001f\u007f]/.test(s))throw new Error(p+': expected one exact summary');
  return s;
};
const name=str(300);
const notFalse=(v:unknown,p:string)=>{if(v!==true)throw new Error(p+': expected native summary-only scope');return true as const;};
export const delegationCandidate=obj({userId:guid,name,permitId:guid,summary:delegationSummary,expiresAt:instant});
export const currentDelegation=obj({id:guid,userId:guid,name,createdAt:instant,expiresAt:instant});
export const delegationOwner=obj({nativeTextDelegationOnly:notFalse,canManageDelegations:bool,delegations:arr(currentDelegation,100),candidates:arr(delegationCandidate,100)});
export const delegatedSummary=obj({id:guid,summary:delegationSummary,dueDate:date});
export function delegatedDetail(v:unknown,p:string){
  if(!v||typeof v!=='object'||Object.keys(v).some(k=>!['nativeTextDelegatedSummaryOnly','id','summary','dueDate'].includes(k)))
    throw new Error(p+': unexpected private request data');
  return obj({nativeTextDelegatedSummaryOnly:notFalse,id:guid,summary:delegationSummary,dueDate:date})(v,p);
}
export const delegationAction=oneOf('PERMIT','DELEGATE','REVOKE');
export const delegationPreview=obj({requestId:guid,requestHash:sha256,reviewBasis:sha256,action:delegationAction,canProceed:notFalse,blockers:arr(str(1000),10),fields:(v:unknown)=>v});
const receipt=obj({requestId:guid,requestHash:sha256,action:delegationAction,permitId:guid,delegationId:nullable(guid),expiresAt:instant});
export function delegationLookup(v:unknown,p:string){
  const x=obj({found:bool,receipt:nullable(receipt)})(v,p);
  if(x.found!==!!x.receipt || x.receipt&&((x.receipt.action==='PERMIT')!==(x.receipt.delegationId===null)))throw new Error(p+': mismatched receipt');
  return x;
}
export type DelegationOwner=ReturnType<typeof delegationOwner>;
export type DelegationPreview=ReturnType<typeof delegationPreview>;
export type DelegationAction=ReturnType<typeof delegationAction>;
