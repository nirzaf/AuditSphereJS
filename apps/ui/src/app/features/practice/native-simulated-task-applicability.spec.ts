import {describe,expect,it} from 'vitest';
import {allowedTaskAction,simulatedTaskWorkspace,matchingTaskReceipt,nativeTaskReceipt,shaBasis,type PendingTask} from './native-simulated-task-applicability-contracts';

const ids=Array.from({length:10},(_,i)=>'10000000-0000-4000-8000-00000000000'+i);
const [engagementId,taskId,templateRevisionId,templateStepId,sourceRequestId,sourceReceiptId,proposalId,maker,reviewer,decisionId]=ids;
const flags={nativeSimulatedTaskApplicabilityOnly:true,affectsTaskProgress:false};
const hash='a'.repeat(64),stamp='2026-12-17T01:02:03.000000Z';
const prop={id:proposalId,version:'1',actorUserId:maker,actorName:'Synthetic Manager',reason:'Recorded reason',
 occurredAt:stamp,sourceReceiptId,basisHash:hash,basisJson:'{}',isLatest:true,basisCurrent:true,currentBasisJson:'{}',blocker:null,decision:null};
const view={...flags,engagementId,taskId,taskRevision:'9007199254740993',templateRevisionId,templateStepId,sourceRequestId,
 taskTitle:'Synthetic conditional task',condition:'Synthetic narrow simulation condition',latestProposalId:proposalId,proposal:prop,
 preview:null,canPropose:false,canApprove:true,canReturn:true,canRevoke:false};
describe('scoped simulated conditional task applicability',()=>{
 it('requires exact native marker, no operational effects, and a reviewed non-self current proposal',()=>{
  const w=simulatedTaskWorkspace(view,'root');
  expect(w.taskRevision).toBe('9007199254740993');
  expect(allowedTaskAction('APPROVE',w,reviewer)).toBe(true);
  expect(allowedTaskAction('APPROVE',w,maker)).toBe(false);
  for(const change of [{affectsTaskProgress:true},{nativeSimulatedTaskApplicabilityOnly:false},{condition:''},
    {preview:{sourceRequestId:taskId,sourceReceiptId,basisHash:hash,basisJson:'{}',blocker:null}}]){
   expect(()=>simulatedTaskWorkspace({...view,...change},'root')).toThrow();
  }
 });
 it('can revoke a retained approved proposal after source staleness but cannot approve stale evidence',()=>{
  const w=simulatedTaskWorkspace({...view,canApprove:false,canReturn:false,canRevoke:true,
   proposal:{...prop,basisCurrent:false,currentBasisJson:null,blocker:'Stale',decision:{id:decisionId,version:'1',kind:'APPROVE',actorUserId:reviewer,
     actorName:'Independent Manager',reason:'Prior',occurredAt:stamp}}},'root');
  expect(allowedTaskAction('REVOKE',w,reviewer)).toBe(true);
  expect(allowedTaskAction('APPROVE',w,reviewer)).toBe(false);
  expect(allowedTaskAction('REVOKE',w,maker)).toBe(false);
 });
 it('pins exact scoped private decision receipt to actor/epoch and exact basis',()=>{
  const p:PendingTask={engagementId,taskId,sourceReceiptId,proposalId,priorDecisionId:null,idempotencyKey:sourceRequestId,action:'APPROVE',basisHash:hash};
  const receipt=nativeTaskReceipt({...flags,...p,decisionId,version:'1',actorUserId:reviewer,actorEpoch:'0'},'receipt');
  expect(matchingTaskReceipt(receipt,p,reviewer,'0').decisionId).toBe(decisionId);
  expect(()=>matchingTaskReceipt(receipt,p,maker,'0')).toThrow();
  expect(()=>matchingTaskReceipt({...receipt,basisHash:'b'.repeat(64)},p,reviewer,'0')).toThrow();
 });
 it('hashes exact opaque UTF-8 bytes without parsing or reserializing the basis document',async()=>{
  expect(await shaBasis('{}')).toBe('44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
  expect(await shaBasis('{ }')).not.toBe(await shaBasis('{}'));
 });
});
