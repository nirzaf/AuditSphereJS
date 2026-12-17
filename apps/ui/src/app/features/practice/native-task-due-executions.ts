import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { decodeNativeTaskDuePage, decodeTaskDueLookup, decodeTaskDuePreview, decodeTaskDueReceipt, decodeTaskDueState,
  taskDueId, type TaskDuePage } from './native-task-due-contracts';

type Cursor=NonNullable<TaskDuePage['nextCursor']>;
type Preview=ReturnType<typeof decodeTaskDuePreview>;
type Receipt=ReturnType<typeof decodeTaskDueReceipt>;
type Decision={owner:string;actorId:string;actorEpoch:string;preview:Preview};

@Component({
  selector:'audit-native-task-due',imports:[FormsModule],
  template:`
    <main class="workspace">
      <h1>Local task-due executions</h1>
      <p>This view covers this exact task-due rule’s local follow-up records only. It does not show all reminders and does not
        enable automatic schedules, timer runs, external notifications, dispatch or operational recovery.</p>
      @if (history.loading()) { <p role="status">Checking current local execution history…</p> }
      @if (history.error()) { <p role="alert">{{history.error()}}</p> }
      <button type="button" [disabled]="history.loading()||busy()" (click)="refresh()">Refresh local history</button>
      @if (history.data(); as page) {
        <section aria-label="Recorded local task-due executions">
          <h2>Recorded local executions</h2>
          @if (!page.items.length) { <p>No local task-due executions are visible for this rule and page.</p> }
          <ul>
            @for (e of page.items; track e.operationId) {
              <li [attr.data-operation-id]="e.operationId" [attr.data-source-task-id]="e.sourceId">
                <strong>{{ e.state==='COMPLETED' ? 'Internal follow-up task created' :
                  e.state==='SUPPRESSED' ? 'Suppressed; no follow-up task created' : e.state==='EVIDENCE_UNAVAILABLE' ?
                  'Outcome evidence unavailable; task creation is not verified' : 'Queued locally; no task committed yet' }}</strong>
                <p>Source task <code>{{e.sourceId}}</code> · due {{e.sourceDueDate}} · due revision {{e.dueRevision}}</p>
                <p>Rule version {{ e.ruleVersion }} · recorded {{e.createdAt}}</p>
                @if (e.createdTaskId) { <p>Follow-up task <code>{{e.createdTaskId}}</code></p> }
              </li>
            }
          </ul>
          @if (prior().length) { <button type="button" [disabled]="busy()" (click)="newer()">Newer local executions</button> }
          @if (page.hasMore) { <button type="button" [disabled]="busy()" (click)="older()">Older local executions</button> }
        </section>
        @if (!requestedForm()) {
          <button type="button" [disabled]="busy()" (click)="openForm()">Check on-demand task availability</button>
        }
      }
      @if (formState.loading()) { <p role="status">Checking this rule’s on-demand scope…</p> }
      @if (formState.error()) { <p role="alert">{{formState.error()}}</p> }
      @if (formState.data(); as command) {
        @if (command.canRunNativePulse) {
          <fieldset [disabled]="locked()">
            <legend>Prepare one local follow-up for a known task</legend>
            <label>Known task ID <input maxlength="36" type="text" autocomplete="off" spellcheck="false"
              [ngModel]="taskId()" (ngModelChange)="changeTask($event)"></label>
            <button type="button" [disabled]="!validTask()" (click)="prepare()">Preview one local follow-up</button>
          </fieldset>
        } @else { <p>On-demand execution is unavailable for your current rule and scope.</p> }
      }
      @if (preview(); as p) {
        <section aria-label="Exact local task due preview">
          <h2>Review one on-demand local request</h2>
          <p>Source task <code>{{p.preview.taskId}}</code> · due {{p.preview.dueDate}}</p>
          <p>Responsible staff ID <code>{{p.preview.recipientUserId}}</code></p>
          <p>Only a local internal follow-up may be queued. This does not create a message or change the source task.</p>
          <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)">
            I reviewed the exact source, recipient and local-only action.</label>
          <button type="button" [disabled]="busy()||!assent()" (click)="commit()">Queue this local follow-up</button>
          <button type="button" [disabled]="busy()" (click)="cancel()">Cancel request</button>
        </section>
      }
      @if (pending()) {
        <p role="alert">The request may have been recorded. Do not queue another. You can read the exact original receipt.</p>
        <button type="button" [disabled]="busy()" (click)="readReceipt()">Read exact original local receipt</button>
      }
      @if (notice()) { <p role="status">{{notice()}}</p> }
    </main>
  `,
  styles:`.workspace{max-width:72rem;margin:auto;padding:1.25rem}section,fieldset{margin-block:1rem}
    label{display:block;margin:.5rem}button{margin:.35rem}li{margin:.6rem 0}code{overflow-wrap:anywhere}`,
})
export class NativeTaskDueExecutions {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  private readonly id=routeGuid();
  private readonly base=computed(()=>this.id()?`/api/ui/practice/reminder-rules/${this.id()}`:null);
  private readonly pulse=computed(()=>{const base=this.base();return base?base+'/native-pulse':null;});
  protected readonly position=signal<{owner:string;cursor:Cursor}|null>(null);
  private readonly seen=signal<{owner:string;list:(Cursor|null)[]}|null>(null);
  protected readonly prior=computed(()=>{const saved=this.seen();return saved&&saved.owner===this.owner()?saved.list:[];});
  private readonly requestForm=signal<string|null>(null);
  protected readonly requestedForm=computed(()=>!!this.owner()&&this.requestForm()===this.owner());
  protected readonly history=this.api.resource(()=>{
    const base=this.base(), owner=this.owner(), position=this.position();
    if(!base||!owner)return null;
    const after=position&&position.owner===owner?position.cursor:null;
    const q=new URLSearchParams({pageSize:'25'});
    if(after){q.set('afterCreatedAt',after.createdAt);q.set('afterOperationId',after.operationId);}
    return base+'/executions?'+q;
  },(raw,p)=>{
    const v=decodeNativeTaskDuePage(raw,p);
    if(v.ruleId!==this.id())throw new Error('Wrong published rule scope.');
    return v;
  },'This exact local task-due history is unavailable for your current role or configuration.');
  protected readonly formState=this.api.resource(()=>this.requestedForm()&&this.history.data()&&this.pulse()
    ? this.pulse()+'/state' : null,(raw,p)=>{
    const v=decodeTaskDueState(raw,p);
    if(v.ruleId!==this.id())throw new Error('Wrong published rule scope.');
    return v;
  },'Current on-demand task authority is required.');
  protected readonly taskId=signal('');
  protected readonly validTask=computed(()=>taskDueId.test(this.taskId().trim().toLowerCase()));
  protected readonly busy=signal(false);
  protected readonly assent=signal(false);
  protected readonly notice=signal('');
  private readonly offered=signal<Decision|null>(null);
  private readonly unresolved=signal<Decision|null>(null);
  protected readonly preview=computed(()=>this.offered()?.owner===this.owner()?this.offered():null);
  protected readonly pending=computed(()=>this.unresolved()?.owner===this.owner()?this.unresolved():null);
  protected readonly locked=computed(()=>this.busy()||!!this.preview()||!!this.pending());
  private owner(){const scope=this.session.staffScopeKey(),id=this.id();return scope&&id?scope+'/'+id:null;}
  protected openForm(){const owner=this.owner();if(owner&&this.history.data())this.requestForm.set(owner);}
  protected changeTask(task:string){this.taskId.set(task);this.assent.set(false);this.notice.set('');}
  protected refresh(){
    if(this.history.loading()||this.busy())return;
    const same=this.position()===null;
    this.position.set(null);this.seen.set(null);
    if(same)this.history.reload();
  }
  protected older(){
    const owner=this.owner(), p=this.history.data(), c=this.position();
    if(!owner||!p?.nextCursor||this.history.loading()||this.busy())return;
    this.seen.set({owner,list:[...this.prior(),c?.owner===owner?c.cursor:null]});this.position.set({owner,cursor:p.nextCursor});
  }
  protected newer(){
    const owner=this.owner(),stack=this.prior(), c=stack.at(-1);
    if(!owner||!stack.length||this.history.loading()||this.busy())return;
    this.seen.set({owner,list:stack.slice(0,-1)});this.position.set(c?{owner,cursor:c}:null);
  }
  protected cancel(){if(!this.busy()){this.offered.set(null);this.assent.set(false);}}
  protected async prepare(){
    const owner=this.owner(), actor=this.session.current(), base=this.pulse(), taskId=this.taskId().trim().toLowerCase();
    if(!owner||!actor?.staff||!base||!this.formState.data()?.canRunNativePulse||!taskDueId.test(taskId)||this.locked())return;
    const requestId=crypto.randomUUID();
    this.busy.set(true);this.notice.set('');
    try{
      const out=await this.api.command(base+'/preview',{requestId,taskId});
      if(owner!==this.owner())return;
      if(!out.ok){this.notice.set(out.message);return;}
      const p=decodeTaskDuePreview(out.value,'local task preview');
      if(p.ruleId!==this.id()||p.requestId!==requestId||p.taskId!==taskId)throw new Error('Wrong exact task.');
      this.offered.set({owner,actorId:actor.userId,actorEpoch:actor.generation,preview:p});this.assent.set(false);
    }catch{if(owner===this.owner())this.notice.set('The exact local preview did not verify. No request was queued.');}
    finally{this.busy.set(false);}
  }
  protected async commit(){
    const d=this.preview(),base=this.pulse();
    if(!d||!base||!this.formState.data()?.canRunNativePulse||!this.assent()||this.busy()||this.pending())return;
    this.busy.set(true);this.offered.set(null);this.assent.set(false);this.unresolved.set(d);
    const p=d.preview;
    try{
      const out=await this.api.command(base,{requestId:p.requestId,taskId:p.taskId,expectedRequestHash:p.requestHash,reviewed:true});
      if(d.owner!==this.owner())return;
      if(!out.ok){
        this.notice.set(out.unknown?'The local queue response was not confirmed. Read the original retained receipt.':out.message);
        if(!out.unknown&&out.code!=='idempotency.conflict')this.unresolved.set(null);
        return;
      }
      this.verify(d,decodeTaskDueReceipt(out.value,'local task receipt'));
    }catch{if(d.owner===this.owner())this.notice.set('The response is uncertain. Read the original retained receipt; do not repeat this request.');}
    finally{this.busy.set(false);}
  }
  protected async readReceipt(){
    const d=this.pending(),base=this.pulse();if(!d||!base||this.busy())return;
    const p=d.preview;this.busy.set(true);
    try{
      const result=await this.api.get(`${base}/receipts/${p.requestId}?requestHash=${p.requestHash}`,decodeTaskDueLookup);
      if(d.owner!==this.owner())return;
      if(!result.found||!result.receipt)throw new Error('Exact actor receipt unavailable.');
      this.verify(d,result.receipt);
    }catch{if(d.owner===this.owner())this.notice.set('The original receipt was not verified. No repeat was sent.');}
    finally{this.busy.set(false);}
  }
  private verify(d:Decision,r:Receipt){
    const p=d.preview;
    if(r.actorUserId!==d.actorId||r.actorEpoch!==d.actorEpoch||r.ruleId!==p.ruleId||r.requestId!==p.requestId||
      r.requestHash!==p.requestHash||r.taskId!==p.taskId||r.ruleRevisionId!==p.ruleRevisionId||
      r.dueDate!==p.dueDate||r.recipientUserId!==p.recipientUserId||r.engagementId!==p.engagementId)
      throw new Error('Wrong precise retained actor receipt.');
    this.unresolved.set(null);this.taskId.set('');
    this.notice.set('Local request receipt verified. Follow-up creation is shown only when recorded in history.');
    this.history.reload();
  }
}
