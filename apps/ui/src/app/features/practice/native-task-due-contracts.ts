import { arr, bool, date, DecodeError, guid, instant, nat, nullable, obj, oneOf, sha256, str, type Decoder } from '../../core/decode';

export const taskDueId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const native:Decoder<true>=(v,p)=>{if(v!==true)throw new DecodeError(p+': local TASK_DUE marker required');return true;};
const noOperations:Decoder<false>=(v,p)=>{if(v!==false)throw new DecodeError(p+': no operations access through this view');return false;};
const alwaysNull:Decoder<null>=(v,p)=>{if(v!==null)throw new DecodeError(p+': off-scope links are unavailable');return null;};
const state=oneOf('QUEUED','COMPLETED','SUPPRESSED','EVIDENCE_UNAVAILABLE');
const positive:Decoder<number>=(v,p)=>{const n=nat(v,p);if(!n)throw new DecodeError(p+': expected retained positive revision');return n;};
const row=obj({operationId:guid,ruleRevisionId:guid,ruleVersion:positive,clientId:guid,engagementId:guid,
  state,errorCode:nullable(str(100)),createdAt:instant,nextAttemptAt:instant,sourceKind:oneOf('TASK_DUE'),
  sourceId:guid,dueRevision:positive,sourceDueDate:date,recipientUserId:guid,sourceHref:alwaysNull,createdTaskId:nullable(guid)});
const cursor=obj({createdAt:instant,operationId:guid});
export const taskDuePageDecoder=obj({nativeLocalTaskRemindersOnly:native,ruleId:guid,items:arr(row,25),hasMore:bool,
  nextCursor:nullable(cursor),canOpenOperations:noOperations});
export type TaskDuePage=ReturnType<typeof taskDuePageDecoder>;
export function decodeNativeTaskDuePage(raw:unknown,p:string){
  const d=taskDuePageDecoder(raw,p);
  const tail=d.items.at(-1), c=d.nextCursor;
  if(d.hasMore!==!!c||c&&(!tail||c.createdAt!==tail.createdAt||c.operationId!==tail.operationId||d.items.length!==25)||
     new Set(d.items.map(x=>x.operationId)).size!==d.items.length||
     d.items.some(e=>(e.state==='COMPLETED')!==!!e.createdTaskId||e.createdTaskId===e.sourceId||
       (e.state==='EVIDENCE_UNAVAILABLE'
         ? e.errorCode!=='workflow-reminder-result-evidence-unavailable'
         : (e.state==='SUPPRESSED')!==!!e.errorCode||e.errorCode==='workflow-reminder-result-evidence-unavailable')))
    throw new DecodeError(p+': inconsistent local task execution evidence');
  return d;
}
export const decodeTaskDueState=obj({nativeLocalTaskRemindersOnly:native,ruleId:guid,canRunNativePulse:bool});
const pin={nativeLocalTaskRemindersOnly:native,ruleId:guid,taskId:guid,requestId:guid,requestHash:sha256,
  ruleRevisionId:guid,dueDate:date,recipientUserId:guid,engagementId:guid};
export const decodeTaskDuePreview=obj({...pin,canProceed:native});
const epoch:Decoder<string>=(v,p)=>{
  if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,18})$/.test(v)||BigInt(v)>9223372036854775807n)
    throw new DecodeError(p+': retained exact actor epoch required');return v;
};
export const decodeTaskDueReceipt=obj({...pin,operationId:guid,actorUserId:guid,actorEpoch:epoch});
export const decodeTaskDueLookup=obj({found:bool,receipt:nullable(decodeTaskDueReceipt)});
