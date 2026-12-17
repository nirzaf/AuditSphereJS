import {Component,DestroyRef,effect,inject,signal,untracked} from '@angular/core';
import {FormControl,ReactiveFormsModule} from '@angular/forms';
import {MatButtonModule} from '@angular/material/button';
import {Api,routeGuid} from '../../core/api';
import {decode} from '../../core/decode';
import {SessionService} from '../../core/session';
import {TabDrafts,type DraftScope} from '../../core/tab-drafts';
import {SHARED} from '../../core/ui';
import {simulatedTaskWorkspace,allowedTaskAction,requireTaskScope,nativeTaskHistory,nativeTaskReceipt,matchingTaskReceipt,
 pendingTask,shaBasis,type PendingTask,type SimulatedTask,type SimulatedTaskAction} from './native-simulated-task-applicability-contracts';

const url=(e:string,t:string)=>'/api/ui/engagements/'+e+'/workflow/tasks/'+t+'/applicability';
type ExactReview={p:PendingTask; body:Record<string,unknown>; order:SimulatedTask; reason:string;reviewBasis:string};

@Component({selector:'audit-native-simulated-task-applicability',imports:[ReactiveFormsModule,MatButtonModule,...SHARED],template:`
 <audit-page-header title="Simulated task applicability" eyebrow="Conditional workflow task"
  description="Records a review of the condition against one accepted simulation source. It never excludes or completes a task, changes progress, clears a hold, or approves professional work." />
 <audit-state [loading]="resource.loading()" [error]="resource.error()" label="the exact current simulated task policy" />
 @if(w();as x){
  <section class="panel"><h2>{{x.taskTitle}}</h2><p>Condition: {{x.condition}}</p>
   <p>Approved template revision {{x.templateRevisionId}} · exact step {{x.templateStepId}}</p>
   <p>Task revision {{x.taskRevision}} · configured simulation request {{x.sourceRequestId}}.</p>
   @if(pending()){
    <p>A previous action is unconfirmed. No command will be resent; the retained receipt and current state are separate.</p>
    <button matButton [disabled]="busy()" (click)="recover()">Read saved applicability decision</button>
   } @else {
    <button matButton [disabled]="busy() || !!review()" (click)="loadSource()">Inspect the exact accepted simulation request</button>
    @if(x.preview;as s){
      @if(s.sourceReceiptId&&s.basisHash&&!s.blocker){<p>Accepted simulation receipt {{s.sourceReceiptId}} · basis SHA-256 <code>{{s.basisHash}}</code></p>}
      @else{<p>This simulation source is not current and cannot be used for approval.</p>}
    }
    @if(x.proposal;as p){
     <p>Proposal by {{p.actorName}} · {{p.reason}}</p>
     <p>Recorded decision: <strong>{{p.decision?.kind ?? 'Awaiting independent review'}}</strong></p>
     @if(!p.basisCurrent){<p>The retained basis is stale; this is not current applicability.</p>}
    }
    @if(can('PROPOSE') || can('APPROVE') || can('REVOKE')){
     <label for="sim-task-reason">Reason for the applicability review</label>
     <textarea id="sim-task-reason" [formControl]="reason" maxlength="1000" [readOnly]="busy() || !!review()"></textarea>
     @if(!review()){
      @if(can('PROPOSE')){<button matButton [disabled]="busy()" (click)="prepare('PROPOSE')">Review exact proposal</button>}
      @if(can('APPROVE')){<button matButton [disabled]="busy()" (click)="prepare('APPROVE')">Review independent approval</button>}
      @if(can('REVOKE')){<button matButton [disabled]="busy()" (click)="prepare('REVOKE')">Review revocation of approval</button>}
     }
    }
    @if(review();as r){
     <section class="panel" aria-label="Exact applicability proposal or decision">
      <h3>{{labels[r.p.action]}}</h3><p>{{r.reason}}</p>
      <p>Exact task revision {{r.order.taskRevision}} · accepted simulation receipt {{r.p.sourceReceiptId}} · basis SHA-256 <code>{{r.p.basisHash}}</code></p>
      <label><input type="checkbox" [formControl]="assent" /> I reviewed this exact scoped task, source basis and decision.</label>
      <button matButton="filled" [disabled]="busy() || !assent.value" (click)="commit()">{{labels[r.p.action]}}</button>
      <button matButton [disabled]="busy()" (click)="clearReview()">Cancel review</button>
     </section>
    }
   }
   <button matButton [disabled]="busy()" (click)="loadHistory()">Read retained applicability history</button>
   @if(history();as h){
    <ul aria-label="Retained applicability events">
      @for(i of h.items;track i.id){<li>{{i.kind}} · {{i.actorName}} · {{i.reason}} · {{i.occurredAt}}</li>}
      @empty{<li>No retained events in this exact scoped history.</li>}
    </ul>
    @if(h.nextCursor){<button matButton [disabled]="busy()" (click)="loadHistory(h.nextCursor)">Read older applicability events</button>}
   }
  </section>
 }
 <audit-command-message [message]="message()" [failed]="failed()" />
`,styles:['textarea{display:block;width:min(34rem,100%)} code,p,li{overflow-wrap:anywhere}']})
export class NativeSimulatedTaskApplicability{
 private readonly api=inject(Api);private readonly session=inject(SessionService);private readonly drafts=inject(TabDrafts);
 private readonly engagement=routeGuid('engagementId');private readonly task=routeGuid('taskId');
 readonly resource=this.api.resource(()=>{const e=this.engagement(),t=this.task();return e&&t?url(e,t):null;},simulatedTaskWorkspace,'Current authorized conditional simulation task required.');
 readonly w=signal<SimulatedTask|null>(null);readonly review=signal<ExactReview|null>(null);readonly pending=signal<PendingTask|null>(null);
 readonly history=signal<ReturnType<typeof nativeTaskHistory>|null>(null);
 readonly busy=signal(false);readonly failed=signal(false);readonly message=signal('');
 readonly reason=new FormControl('',{nonNullable:true});readonly assent=new FormControl(false,{nonNullable:true});
 readonly labels={PROPOSE:'Save reviewed applicability proposal',APPROVE:'Record independent applicability approval',REVOKE:'Revoke exact applicability approval'};
 private scope:DraftScope|null=null;private serial=0;private destroyed=false;
 constructor(){
  effect(()=>{
   const x=this.resource.data(),actor=this.session.current(),epoch=this.session.invalidation(),e=this.engagement(),t=this.task();
   untracked(()=>{
    const serial=++this.serial;this.w.set(null);this.scope=null;this.pending.set(null);this.history.set(null);this.clearReview();
    this.busy.set(false);this.failed.set(false);this.message.set('');
    if(x&&actor?.staff&&e&&t){
     if(x.engagementId!==e||x.taskId!==t){this.failed.set(true);this.message.set("The current conditional task did not match this route.");return;}
     void this.restore(x,serial,epoch);
    }
   });
  });
  inject(DestroyRef).onDestroy(()=>{this.destroyed=true;});
 }
 private valid(serial:number,epoch:number){return !this.destroyed&&serial===this.serial&&epoch===this.session.invalidation()&&!!this.session.current()?.staff;}
 private async restore(x:SimulatedTask,serial:number,epoch:number){
  try{
   const digest=await shaBasis(JSON.stringify([x.engagementId,x.taskId,x.templateRevisionId,x.templateStepId,x.sourceRequestId]));
   if(!this.valid(serial,epoch))return;
   const scope={entity:'native-simulated-task-appl-'+x.engagementId+'-'+x.taskId,baseRevision:digest};
   const p=this.drafts.readPendingSubmission(scope,pendingTask);
   if(p.state==='ready')this.pending.set(requireTaskScope(p.draft.value,x.engagementId,x.taskId));
   else if(p.state==='stale'||p.state==='unavailable')throw new Error('Unsafe recovery state');
   this.scope=scope;this.w.set(x);
  }catch{if(this.valid(serial,epoch)){this.failed.set(true);this.message.set('Exact task or recovery state is unavailable. No decision can be sent.');}}
 }
 clearReview(){this.review.set(null);this.assent.setValue(false);}
 can(action:SimulatedTaskAction){const x=this.w(),a=this.session.current();return !!x&&!!a&&allowedTaskAction(action,x,a.userId);}
 private async fresh(x:SimulatedTask,wantSource=false){
  const suffix=wantSource?'?sourceRequestId='+encodeURIComponent(x.sourceRequestId):'';
  const next=requireTaskScope(await this.api.get(url(x.engagementId,x.taskId)+suffix,simulatedTaskWorkspace),x.engagementId,x.taskId);
  if(x.templateRevisionId!==next.templateRevisionId||x.templateStepId!==next.templateStepId||x.sourceRequestId!==next.sourceRequestId||
   x.condition!==next.condition)throw new Error('Changed exact conditional task origin');
  return next;
 }
 async loadSource(){
  const x=this.w(),serial=this.serial,epoch=this.session.invalidation();
  if(!x||this.busy()||this.pending()||this.review()||!this.valid(serial,epoch))return;
  this.busy.set(true);
  try{
   const next=await this.fresh(x,true);
   if(this.valid(serial,epoch)){this.w.set(next);this.failed.set(false);this.message.set('');}
  }catch{if(this.valid(serial,epoch)){this.failed.set(true);this.message.set('The exact configured simulation source could not be verified.');}}
  finally{if(this.valid(serial,epoch))this.busy.set(false);}
 }
 async prepare(action:SimulatedTaskAction){
  const w=this.w(),serial=this.serial,epoch=this.session.invalidation(),reason=this.reason.value.trim();
  if(!w||!reason||reason.length>1000||/[\u0000-\u001f\u007f]/.test(reason)||!this.can(action)||this.busy()||this.pending()||this.review()||!this.valid(serial,epoch))return;
  const source=action==='PROPOSE'?w.preview:w.proposal;
  if(!source?.sourceReceiptId||!source.basisHash||!source.basisJson)return;
  this.busy.set(true);
  try{
   if(await shaBasis(source.basisJson)!==source.basisHash)throw new Error('Reviewed basis hash mismatch');
   if(!this.valid(serial,epoch)||this.w()!==w||this.reason.value.trim()!==reason)return;
   const p:PendingTask={engagementId:w.engagementId,taskId:w.taskId,idempotencyKey:crypto.randomUUID(),
    proposalId:action==='PROPOSE'?null:w.proposal!.id,priorDecisionId:w.proposal?.decision?.id&&action==='REVOKE'?w.proposal.decision.id:null,
    action,basisHash:source.basisHash,sourceReceiptId:source.sourceReceiptId};
   const body=action==='PROPOSE'?{sourceReceiptId:p.sourceReceiptId,expectedProposalId:w.latestProposalId}:
    {proposalId:p.proposalId,expectedDecisionId:p.priorDecisionId,kind:action};
   this.assent.setValue(false);this.review.set({p,reason,order:w,reviewBasis:source.basisJson,
    body:{...body,reason,basisHash:p.basisHash,idempotencyKey:p.idempotencyKey,expectedTaskRevision:w.taskRevision,reviewed:true}});
  }catch{if(this.valid(serial,epoch)){this.failed.set(true);this.message.set('Exact reviewed evidence basis could not be verified.');}}
  finally{if(this.valid(serial,epoch))this.busy.set(false);}
 }
 async commit(){
  const r=this.review(), scope=this.scope,actor=this.session.current(),serial=this.serial,epoch=this.session.invalidation();
  if(!r||!scope||!actor||!this.assent.value||this.busy()||this.pending()||!this.can(r.p.action)||!this.valid(serial,epoch))return;
  this.busy.set(true);this.message.set('');
  try{
   const x=await this.fresh(r.order,r.p.action==='PROPOSE'),source=r.p.action==='PROPOSE'?x.preview:x.proposal;
   if(!this.valid(serial,epoch))return;
   if(!allowedTaskAction(r.p.action,x,actor.userId)||x.taskRevision!==r.order.taskRevision||
    x.latestProposalId!==r.order.latestProposalId||!source||source.basisJson!==r.reviewBasis||source.basisHash!==r.p.basisHash||
    source.sourceReceiptId!==r.p.sourceReceiptId||(r.p.action!=='PROPOSE'&&(x.proposal?.decision?.id??null)!==r.p.priorDecisionId)){
    this.w.set(x);this.clearReview();throw new Error('Reviewed task basis changed');
   }
   if(!this.drafts.save(scope,r.p,pendingTask,true))throw new Error('Recovery checkpoint unavailable');
   this.pending.set(r.p);this.history.set(null);this.clearReview();
   const endpoint=r.p.action==='PROPOSE'?'/proposals':'/decisions';
   const response=await this.api.command(url(r.p.engagementId,r.p.taskId)+endpoint,r.body);
   if(!this.valid(serial,epoch))return;
   if(!response.ok){
    if(!response.unknown&&this.drafts.clear(scope.entity)){this.pending.set(null);this.failed.set(true);this.message.set(response.message);return;}
    throw new Error('Applicability command outcome unknown');
   }
   const receipt=matchingTaskReceipt(decode(nativeTaskReceipt,response.value),r.p,actor.userId,actor.generation);
   await this.confirm(receipt,r.p,serial,epoch);
  }catch{if(this.valid(serial,epoch)){this.failed.set(true);this.message.set(this.pending()?'The result is unconfirmed. Read the saved receipt without resending.':'The reviewed task or source changed. Review it again before taking action.');}}
  finally{if(this.valid(serial,epoch))this.busy.set(false);}
 }
 async recover(){
  const p=this.pending(),actor=this.session.current(),serial=this.serial,epoch=this.session.invalidation();
  if(!p||!actor||!this.w()||this.busy()||!this.valid(serial,epoch))return;
  this.busy.set(true);
  try{
   const receipt=matchingTaskReceipt(await this.api.get(url(p.engagementId,p.taskId)+'/receipts/'+p.idempotencyKey,nativeTaskReceipt),p,actor.userId,actor.generation);
   await this.confirm(receipt,p,serial,epoch);
  }catch{if(this.valid(serial,epoch)){this.failed.set(true);this.message.set('No matching saved receipt and current state were verified. No command was resent.');}}
  finally{if(this.valid(serial,epoch))this.busy.set(false);}
 }
 private async confirm(r:ReturnType<typeof nativeTaskReceipt>,p:PendingTask,serial:number,epoch:number){
  const old=this.w();if(!old)throw new Error('No current task');
  const x=await this.fresh(old);
  if(!this.valid(serial,epoch))return;
  const exact=x.proposal;
  if(!exact||exact.id!==r.proposalId||exact.basisHash!==p.basisHash||exact.sourceReceiptId!==p.sourceReceiptId||
    (p.action==='PROPOSE'? exact.actorUserId!==r.actorUserId : exact.decision?.id!==r.decisionId||exact.decision?.kind!==p.action))
     throw new Error('The retained receipt is historical; current state must be read separately');
  if(!this.scope||!this.drafts.clear(this.scope.entity))throw new Error('Recovery unavailable');
  this.w.set(x);this.pending.set(null);this.reason.reset();this.failed.set(false);this.message.set('Exact recorded applicability event verified: '+p.action+'. Task progress was not changed.');
 }
 async loadHistory(cursor:ReturnType<typeof nativeTaskHistory>['nextCursor']=null){
  const x=this.w(),serial=this.serial,epoch=this.session.invalidation();
  if(!x||this.busy()||!this.valid(serial,epoch)||(cursor!==null&&cursor!==this.history()?.nextCursor))return;
  this.busy.set(true);this.history.set(null);
  const suffix=cursor?'?'+new URLSearchParams({afterOccurredAt:cursor.occurredAt,afterType:cursor.recordType,afterId:cursor.id}):'';
  try{
   const h=requireTaskScope(await this.api.get(url(x.engagementId,x.taskId)+'/history'+suffix,nativeTaskHistory),x.engagementId,x.taskId);
   if(this.valid(serial,epoch)){this.history.set(h);this.failed.set(false);}
  }catch{if(this.valid(serial,epoch)){this.failed.set(true);this.message.set('The exact retained history could not be verified.');}}
  finally{if(this.valid(serial,epoch))this.busy.set(false);}
 }
}
