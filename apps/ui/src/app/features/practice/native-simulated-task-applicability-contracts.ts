import {decode,guid,nullable,obj,oneOf,sha256,str,type Decoder} from '../../core/decode';
import {decodeApplicabilityHistory,decodeApplicabilityReceipt,decodeTaskApplicability} from './workflow-task-applicability';

const flags:Decoder<true>=(v,p)=>{
 if(!v||typeof v!=='object'||!('nativeSimulatedTaskApplicabilityOnly' in v)||v.nativeSimulatedTaskApplicabilityOnly!==true||
    !('affectsTaskProgress' in v)||v.affectsTaskProgress!==false)throw new Error(p+': unsupported task applicability scope');
 return true;
};
const origin=obj({taskTitle:str(300),condition:str(500),templateRevisionId:guid,templateStepId:guid,sourceRequestId:guid});
export function simulatedTaskWorkspace(v:unknown,path:string){
 flags(v,path);
 const a=decodeTaskApplicability(v,path),o=origin(v,path);
 if(!o.taskTitle.trim()||!o.condition.trim()||a.preview&&a.preview.sourceRequestId!==o.sourceRequestId)
  throw new Error('Unexpected conditional task or source scope');
 return {...a,...o};
}
export type SimulatedTask=ReturnType<typeof simulatedTaskWorkspace>;
export const requireTaskScope=<T extends {engagementId:string;taskId:string}>(s:T,e:string,t:string):T=>{
 if(s.engagementId!==e||s.taskId!==t)throw new Error('Wrong conditional task scope');return s;
};
const nativeAction=oneOf('PROPOSE','APPROVE','RETURN','REVOKE');
export type SimulatedTaskAction=Exclude<ReturnType<typeof nativeAction>,'RETURN'>;
export const allowedTaskAction=(action:SimulatedTaskAction,w:SimulatedTask,actorId:string):boolean=>{
 if(action==='PROPOSE')return w.canPropose&&w.preview?.sourceRequestId===w.sourceRequestId&&!!w.preview.sourceReceiptId&&!!w.preview.basisHash&&!!w.preview.basisJson;
 const p=w.proposal;
 return !!p&&p.isLatest&&p.id===w.latestProposalId&&p.actorUserId!==actorId&&
  (action==='APPROVE'?w.canApprove&&p.basisCurrent&&p.decision===null:w.canRevoke&&p.decision?.kind==='APPROVE');
};
export const nativeTaskHistory=(v:unknown,p:string)=>{flags(v,p);return decodeApplicabilityHistory(v,p);};
const actorEpoch:Decoder<string>=(v,p)=>{const s=str(19)(v,p);if(!/^(0|[1-9]\d{0,18})$/.test(s))throw new Error(p+': invalid actor epoch');return s;};
const facts=obj({actorUserId:guid,actorEpoch,action:nativeAction,basisHash:sha256});
export function nativeTaskReceipt(v:unknown,p:string){
 flags(v,p);
 return {...decodeApplicabilityReceipt(v,p),...facts(v,p)};
}
export const pendingShape=obj({engagementId:guid,taskId:guid,idempotencyKey:guid,proposalId:nullable(guid),priorDecisionId:nullable(guid),
 sourceReceiptId:guid,action:oneOf('PROPOSE','APPROVE','REVOKE'),basisHash:sha256});
export type PendingTask=ReturnType<typeof pendingShape>;
export function pendingTask(v:unknown):PendingTask|null{
 try{
  if(!v||typeof v!=='object'||Object.keys(v).length!==8)return null;
  const p=decode(pendingShape,v);
  return (p.action==='PROPOSE')===(p.proposalId===null)&&(p.action==='REVOKE')===(p.priorDecisionId!==null)?p:null;
 }catch{return null;}
}
export function matchingTaskReceipt(r:ReturnType<typeof nativeTaskReceipt>,p:PendingTask,actor:string,epoch:string){
 requireTaskScope(r,p.engagementId,p.taskId);
 if(r.idempotencyKey!==p.idempotencyKey||r.actorUserId!==actor||r.actorEpoch!==epoch||r.action!==p.action||
  r.basisHash!==p.basisHash||(p.action==='PROPOSE')!==(r.decisionId===null)||
  p.proposalId!==null&&r.proposalId!==p.proposalId||p.priorDecisionId!==null&&r.decisionId===p.priorDecisionId)
  throw new Error('Unmatched private applicability command receipt');
 return r;
}
export async function shaBasis(s:string):Promise<string>{
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
 return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
