import {bool,decode,guid,nat,nullable,obj,oneOf,sha256,str,type Decoder} from '../../core/decode';
import {MAX_PBC_PDF} from '../portal/local-pbc-pdf-contracts';

export const yes:Decoder<true>=(v,p)=>{if(v!==true)throw new Error(p+': simulated transfer scope required');return true;};
const no:Decoder<false>=(v,p)=>{if(v!==false)throw new Error(p+': external operation is outside scope');return false;};
export const simulationOnly={nativeVerifiedSimulatedTransferOnly:yes,externalProviderVerified:no,providerDispatchEnabled:no};
const verification=obj({operationId:guid,verificationId:guid,objectId:guid,contentSha256:sha256});
const fileName:Decoder<string>=(v,p)=>{
 const s=str(116)(v,p);if(!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,111}\.pdf$/i.test(s)||s.includes('..'))throw new Error(p+': invalid exact filename');return s;
};
export const pbcPhase=oneOf('STAGED','RECEIVED','UNDER_REVIEW','ACCEPTED');
const uploadVersion:Decoder<string>=(v,p)=>{
 const s=str(9)(v,p);
 if(!/^[1-9][0-9]{0,8}$/.test(s))throw new Error(p+': invalid upload revision');
 return s;
};
const revision=oneOf('2','3','4','5');
const view=obj({...simulationOnly,pbcRequestId:guid,engagementId:guid,state:pbcPhase,revision,
 uploadId:guid,uploadRevision:uploadVersion,contentSha256:sha256,byteCount:nat,fileName,canVerify:bool,canReview:bool,canAccept:bool,verification:nullable(verification)});
export type SimulatedPbcState=ReturnType<typeof view>;
export const pbcSimulationState:Decoder<SimulatedPbcState>=(v,p)=>{
 const s=view(v,p);
 const states={STAGED:['2',s.canVerify],RECEIVED:['3',s.canReview],UNDER_REVIEW:['4',s.canAccept],ACCEPTED:['5',false]} as const;
 if(s.revision!==states[s.state][0]||s.byteCount<5||s.byteCount>MAX_PBC_PDF||
    (s.state==='STAGED')!==(s.verification===null)||
    s.verification&&s.verification.contentSha256!==s.contentSha256||
    [s.canVerify,s.canReview,s.canAccept].filter(x=>x).length!==Number(states[s.state][1]))
   throw new Error('The exact simulated request and upload state could not be verified.');
 return s;
};
const actionValue=oneOf('VERIFY','UNDER_REVIEW','ACCEPTED');
export type SimulatedPbcAction=ReturnType<typeof actionValue>;
export const allowedAction=(s:SimulatedPbcState):SimulatedPbcAction|null=>
 s.canVerify?'VERIFY':s.canReview?'UNDER_REVIEW':s.canAccept?'ACCEPTED':null;
export const pinnedFields={requestId:guid,expectedRevision:revision,
 reviewedUploadIntentId:guid,reviewedUploadRevision:uploadVersion,reviewedContentSha256Hex:sha256};
export const exactScope=(s:SimulatedPbcState,engagementId:string,requestId:string):SimulatedPbcState=>{
 if(s.engagementId!==engagementId||s.pbcRequestId!==requestId)throw new Error('Mismatched scoped request');return s;
};
export function sameBasis(a:SimulatedPbcState,b:SimulatedPbcState):boolean{
 return a.pbcRequestId===b.pbcRequestId&&a.engagementId===b.engagementId&&a.state===b.state&&a.revision===b.revision&&
   a.uploadId===b.uploadId&&a.uploadRevision===b.uploadRevision&&a.contentSha256===b.contentSha256&&
   a.byteCount===b.byteCount&&a.fileName===b.fileName&&allowedAction(a)===allowedAction(b)&&
   a.verification?.verificationId===b.verification?.verificationId&&a.verification?.operationId===b.verification?.operationId&&
   a.verification?.objectId===b.verification?.objectId;
}

export type PreviewFields={action:SimulatedPbcAction; requestId:string; expectedRevision:SimulatedPbcState['revision'];
 reviewedUploadIntentId:string;reviewedUploadRevision:string;reviewedContentSha256Hex:string};
const previewShape=obj({action:actionValue,requestId:guid,reviewBasis:sha256,requestHash:sha256,canProceed:yes,
 nextState:pbcPhase,nextRevision:revision,nextUploadRevision:uploadVersion});
export type SimulationPreview=ReturnType<typeof previewShape>&{fields:PreviewFields};
const actorEpoch:Decoder<string>=(v,p)=>{const s=str(19)(v,p);if(!/^(0|[1-9]\d{0,18})$/.test(s))throw new Error(p+': invalid actor epoch');return s;};
const transitions={VERIFY:{before:'2',state:'RECEIVED',revision:'3',uploadShift:1},
 UNDER_REVIEW:{before:'3',state:'UNDER_REVIEW',revision:'4',uploadShift:0},
 ACCEPTED:{before:'4',state:'ACCEPTED',revision:'5',uploadShift:0}} as const;
export function readPreview(value:unknown,current:SimulatedPbcState,fields:PreviewFields):SimulationPreview {
 const actual=decode(pbcSimulationState,value),p=decode(previewShape,value),t=transitions[fields.action];
 if(!sameBasis(actual,current)||p.action!==fields.action||p.requestId!==fields.requestId||
  t.before!==current.revision||p.nextState!==t.state||p.nextRevision!==t.revision||p.nextUploadRevision!==String(BigInt(current.uploadRevision)+BigInt(t.uploadShift)))
   throw new Error('The preview did not match the exact simulated source and transition.');
 return {...p,fields};
}
const pending=obj({...pinnedFields,action:actionValue,pbcRequestId:guid,engagementId:guid,requestHash:sha256,reviewBasis:sha256});
export type ReviewPending=ReturnType<typeof pending>;
export function pendingDecoder(v:unknown):ReviewPending|null{
 try{
  if(!v||typeof v!=='object'||Object.keys(v).length!==10)return null;
  const p=decode(pending,v);return p.expectedRevision===transitions[p.action].before?p:null;
 }catch{return null;}
}
const receipt=obj({...simulationOnly,id:guid,actorUserId:guid,actorEpoch,pbcRequestId:guid,engagementId:guid,action:actionValue,
 requestId:guid,requestHash:sha256,reviewBasis:sha256,state:pbcPhase,revision,uploadId:guid,uploadRevision:uploadVersion,
 contentSha256:sha256,verification});
type Receipt=ReturnType<typeof receipt>;
export const readReceipt=(v:unknown)=>decode(receipt,v);
export const readLookup=obj({found:bool,receipt:nullable(receipt)});
export function matchReceipt(r:Receipt,p:ReviewPending,actorId:string,epoch:string):Receipt{
 const t=transitions[p.action];
 if(r.actorUserId!==actorId||r.actorEpoch!==epoch||r.pbcRequestId!==p.pbcRequestId||r.engagementId!==p.engagementId||
  r.action!==p.action||r.requestId!==p.requestId||r.requestHash!==p.requestHash||r.reviewBasis!==p.reviewBasis||
  r.state!==t.state||r.revision!==t.revision||r.uploadId!==p.reviewedUploadIntentId||
  r.uploadRevision!==String(BigInt(p.reviewedUploadRevision)+BigInt(t.uploadShift))||r.contentSha256!==p.reviewedContentSha256Hex||
  r.verification.contentSha256!==p.reviewedContentSha256Hex)throw new Error('Wrong actor-bound reviewed simulation receipt.');
 return r;
}
