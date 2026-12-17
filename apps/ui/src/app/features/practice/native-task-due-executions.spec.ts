import { describe, expect, it } from 'vitest';
import { decodeNativeTaskDuePage, decodeTaskDuePreview, decodeTaskDueState } from './native-task-due-contracts';
const id=(n:number)=>'33d1c100-0000-4000-8000-'+String(n).padStart(12,'0');
const at='2026-12-17T01:00:00.000Z';
const row={operationId:id(1),ruleRevisionId:id(2),ruleVersion:1,clientId:id(3),engagementId:id(4),state:'COMPLETED',
  errorCode:null,createdAt:at,nextAttemptAt:at,sourceKind:'TASK_DUE',sourceId:id(5),dueRevision:1,sourceDueDate:'2026-12-17',
  recipientUserId:id(6),sourceHref:null,createdTaskId:id(7)};
const page={nativeLocalTaskRemindersOnly:true,ruleId:id(8),items:[row],hasMore:false,nextCursor:null,canOpenOperations:false};
describe('restricted local task-due execution facts',()=>{
  it('requires explicit local scope, nonduplicate exact source lineage, and no synthetic task for suppression',()=>{
    expect(decodeNativeTaskDuePage(page,'page').items[0].createdTaskId).toBe(row.createdTaskId);
    const missing={...row,state:'EVIDENCE_UNAVAILABLE',createdTaskId:null,errorCode:'workflow-reminder-result-evidence-unavailable'};
    expect(decodeNativeTaskDuePage({...page,items:[missing]},'page').items[0].state).toBe('EVIDENCE_UNAVAILABLE');
    expect(()=>decodeNativeTaskDuePage({...page,items:[{...missing,createdTaskId:row.createdTaskId}]},'page')).toThrow();
    expect(()=>decodeNativeTaskDuePage({...page,items:[{...missing,errorCode:null}]},'page')).toThrow();
    expect(decodeNativeTaskDuePage({...page,items:[{...row,state:'SUPPRESSED',createdTaskId:null,errorCode:'source.stale'}]},'page').items[0].createdTaskId).toBeNull();
    for (const invalid of [
      {...page,nativeLocalTaskRemindersOnly:false},
      {...page,canOpenOperations:true},
      {...page,items:[row,row]},
      {...page,items:[{...row,sourceKind:'PBC_DUE'}]},
      {...page,items:[{...row,sourceHref:'/app/operations'}]},
      {...page,items:[{...row,state:'SUPPRESSED',errorCode:'source.stale'}]},
      {...page,items:[{...row,createdTaskId:null}]},
      {...page,hasMore:true,nextCursor:{createdAt:at,operationId:row.operationId}},
    ]) expect(()=>decodeNativeTaskDuePage(invalid,'page')).toThrow();
  });
  it('declares native manual authority separately and requires exact reviewer preview pins',()=>{
    const head={nativeLocalTaskRemindersOnly:true,ruleId:id(8)};
    expect(decodeTaskDueState({...head,canRunNativePulse:false},'state').canRunNativePulse).toBe(false);
    expect(()=>decodeTaskDueState(head,'state')).toThrow();
    const preview={...head,taskId:row.sourceId,requestId:id(10),requestHash:'a'.repeat(64),ruleRevisionId:row.ruleRevisionId,
      dueDate:row.sourceDueDate,recipientUserId:row.recipientUserId,engagementId:row.engagementId,canProceed:true};
    expect(decodeTaskDuePreview(preview,'preview').taskId).toBe(row.sourceId);
    expect(()=>decodeTaskDuePreview({...preview,recipientUserId:null},'preview')).toThrow();
  });
});
