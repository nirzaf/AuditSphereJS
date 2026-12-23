import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,nullable,obj,sha256 } from '../../core/decode';
import { allActions,approveFields,exactOutcome,fullTbSampleSet,positiveFixed,prepareFields,readTbSchedule,retainedReceipt,
 sampleAck,sampleInfo,scheduleLookup,schedulePreview,text,type ExactOutcome,type ScheduleAction,type ScheduleRow } from './native-tb-account-sampling-contracts';
type Fields=Record<string,string>;
type ScheduleProof={kind:'schedule';data:ReturnType<typeof schedulePreview>;fields:Fields};
type SampleFields={scheduleId:string;procedureId:string;method:'KEY_ITEM';keyItemThreshold:string;tolerableMisstatement:string;rationale:string;requestId:string};
type SampleProof={kind:'sample';fields:SampleFields;sourceDigest:string;previewDigest:string;reviewBasis:string;outcome:ExactOutcome};
type Proof=ScheduleProof|SampleProof;
const reference=obj({action:allActions,requestId:guid,requestHash:sha256,reviewBasis:sha256,scheduleId:nullable(guid),procedureId:nullable(guid)});
type Reference=ReturnType<typeof reference>;
type Receipt=ReturnType<typeof retainedReceipt>;
const equal=(x:unknown,fields:Fields)=>x!==null&&typeof x==='object'&&Object.keys(x).length===Object.keys(fields).length&&
 Object.entries(fields).every(([k,v])=>(x as Fields)[k]===v);
@Component({
 imports:[MatButtonModule,RouterLink,...SHARED],
 template:`
 <audit-page-header title="Trial balance account balance selection" description="This selects account-balance rows from an independently approved, exact accepted trial balance schedule. It is not transaction sampling, tested evidence or an audit-readiness determination." />
 <button matButton type="button" (click)="view.reload()" [disabled]="busy()">Refresh current account schedules</button>
 <audit-state [loading]="view.loading()" [error]="view.error()" label="scoped trial balance account schedules" />
 @if(view.data();as w){
   @if(w.canPrepare&&!pending()){
     <section class="panel" aria-label="Prepare exact trial balance account schedule"><h2>Prepare an account-balance schedule</h2>
       <label>Schedule rationale<textarea #why aria-label="Schedule rationale" maxlength="4000" [disabled]="busy()" [value]="scheduleRationale()" (input)="scheduleRationale.set(why.value);reset()"></textarea></label>
       <button matButton type="button" (click)="prepareSchedule()" [disabled]="!ready()||busy()||!scheduleRationale().trim()">Preview exact account schedule</button>
     </section>
   }
   <section class="panel" aria-label="Current account balance schedules">
     <h2>Current account-balance schedules</h2>
     @for(s of w.schedules;track s.scheduleId){
       <article [attr.data-schedule-id]="s.scheduleId"><h3>{{s.status}} · {{s.rowCount}} account balance rows</h3>
         <p>{{s.entity}} · {{s.currency}} · exact accepted trial balance dataset <code>{{s.datasetId}}</code>.</p>
         @if(s.canApprove&&!pending()){
           @if(approving()===s.scheduleId){
             <label>Schedule approval conclusion<textarea #why aria-label="Schedule approval conclusion" maxlength="4000" [disabled]="busy()" [value]="approvalConclusion()" (input)="approvalConclusion.set(why.value);reset()"></textarea></label>
             <button matButton type="button" (click)="prepareApproval(s)" [disabled]="!ready()||busy()||!approvalConclusion().trim()">Preview independent schedule approval</button>
           }@else{<button matButton type="button" (click)="chooseApproval(s.scheduleId)" [disabled]="!ready()||busy()">Prepare independent schedule approval</button>}
         }
       </article>
     }@empty{<p>No current supported account-balance schedules are visible.</p>}
   </section>
   @if(w.canSample&&!pending()){
     <section class="panel" aria-label="Select key account balance rows">
       <h2>Key-item selection</h2>
       <p>Includes each account row whose absolute signed balance is at or above the given threshold. Only independently approved account schedules and current applicable procedures can be selected.</p>
       <form (submit)="$event.preventDefault();prepareSample()">
        <fieldset [disabled]="busy()">
         <label>Approved account schedule<select #s aria-label="Approved account schedule" [value]="schedule()" (change)="schedule.set(s.value);reset()"><option value="">Select exact schedule</option>
           @for(item of w.schedules;track item.scheduleId){@if(item.status==='APPROVED'){<option [value]="item.scheduleId">{{item.entity}} · {{item.currency}} · {{item.scheduleId}}</option>}}
         </select></label>
         <label>Current applicable procedure<select #p aria-label="Current applicable procedure" [value]="procedure()" (change)="procedure.set(p.value);reset()"><option value="">Select applicable procedure</option>
           @for(item of w.procedures;track item.procedureId){<option [value]="item.procedureId">{{item.code}} · {{item.title}}</option>}
         </select></label>
         <label>Absolute amount threshold<input #t aria-label="Absolute amount threshold" type="text" inputmode="decimal" maxlength="23" [value]="threshold()" (input)="threshold.set(t.value);reset()" /></label>
         <label>Tolerable misstatement<input #m aria-label="Tolerable misstatement" type="text" inputmode="decimal" maxlength="23" [value]="tolerable()" (input)="tolerable.set(m.value);reset()" /></label>
         <p>Set for this sample. It cannot exceed performance materiality.</p>
         <label>Selection rationale<textarea #r aria-label="Selection rationale" maxlength="4000" [value]="sampleRationale()" (input)="sampleRationale.set(r.value);reset()"></textarea></label>
        </fieldset>
        <button matButton type="submit" [disabled]="!ready()||busy()||!schedule()||!procedure()||!threshold().trim()||!tolerable().trim()||!sampleRationale().trim()">Preview exact key-item account selection</button>
       </form>
     </section>
   }
 }
 @if(proof();as p){
   <section class="panel" aria-label="Review exact trial balance action">
     @if(p.kind==='schedule'){
       <h2>{{p.data.action==='PREPARE'?'Review indicated source rows':'Review independent approval of the exact source rows'}}</h2>
       <p>{{p.data.basis.rowCount}} account rows · {{p.data.basis.entity}} · {{p.data.basis.currency}} · signed total {{p.data.basis.signedTotal}} · absolute total {{p.data.basis.absoluteTotal}} · residual {{p.data.basis.residual}}</p>
       <p>Dataset <code>{{p.data.basis.datasetId}}</code> · retained source digest <code>{{p.data.basis.sourceDigest}}</code>.</p>
       <ul>@for(r of p.data.basis.rows;track r.sourceRowId){<li>{{r.accountCode}} · {{r.accountName}} · {{r.signedAmount}} {{r.currency}} · source line {{r.sourceLine}}</li>}</ul>
       <p>{{p.fields['rationale']||p.fields['conclusion']}}</p>
     }@else{
       <h2>Review exact selected account rows</h2>
       <p>{{p.outcome.selectedCount}} selected of {{p.outcome.populationCount}} account rows · threshold {{p.fields.keyItemThreshold}} · tolerable misstatement {{p.fields.tolerableMisstatement}} · selected absolute amount {{p.outcome.selectedAbsoluteTotal}} · population absolute amount {{p.outcome.populationAbsoluteTotal}}.</p>
       <p>This verifies the deterministic selection only. No tests are recorded or reviewed.</p>
       <ul>@for(r of p.outcome.items;track r.stableRowId){<li>{{r.stableRowId}} · signed balance {{r.signedAmount}} · absolute amount {{r.absoluteAmount}}</li>}</ul>
     }
     <label><input type="checkbox" #tick [checked]="reviewed()" (change)="reviewed.set(tick.checked)" /> I reviewed the exact source, rows and action.</label>
     <button matButton type="button" (click)="execute()" [disabled]="busy()||!reviewed()">{{p.kind==='sample'?'Record reviewed key-item selection':p.data.action==='PREPARE'?'Record reviewed account schedule':'Record independent schedule approval'}}</button>
   </section>
 }
 @if(pending()){
   <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original account selection receipt</button>
 }
 @if(selection();as saved){
   <a [routerLink]="['/app/engagements',id(),'audit-fieldwork','tb-account-selection',saved.selectionId]">Open exact selection and independent review status</a>
   <button matButton type="button" (click)="loadSampleSet()" [disabled]="busy()">Open retained account selection</button>
   @if(sampleSet();as result){
     <section class="panel" aria-label="Retained trial balance account selection">
       <h2>Recorded account selection</h2>
       <p>{{result.selectedCount}} account rows · signed total {{result.selectedSignedTotal}}@if(result.tolerableMisstatement;as tm){ · tolerable misstatement {{tm}}}. Item tests, cut-off and subsequent matching are not available here.</p>
       <ul>@for(r of result.items;track r.selectionItemId){<li [attr.data-source-row-id]="r.sourceRowId">{{r.stableRowId}} · {{r.signedAmount}} {{r.currency}}</li>}</ul>
     </section>
   }
 }
 <p role="status">{{notice()}}</p>
 `,
})
export class NativeTbAccountSampling {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 readonly id=routeGuid();
 private readonly scope=computed(()=>{
  const a=this.session.current();return this.id()&&a?.staff?JSON.stringify([this.id(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 private readonly root=computed(()=>'/api/ui/engagements/'+this.id());
 private readonly base=computed(()=>this.root()+'/native-tb-account-schedules');
 readonly view=this.api.resource(()=>this.scope()?this.base():null,(v,p)=>{
  const x=readTbSchedule(v,p);if(x.engagementId!==this.id())throw new Error('Wrong engagement');return x;
 });
 readonly scheduleRationale=signal('');readonly approvalConclusion=signal('');readonly approving=signal('');
 readonly schedule=signal('');readonly procedure=signal('');readonly threshold=signal('');readonly tolerable=signal('');readonly sampleRationale=signal('');
 readonly ready=signal(false);readonly busy=signal(false);readonly reviewed=signal(false);
 readonly pending=signal<Reference|null>(null);readonly proof=signal<Proof|null>(null);readonly notice=signal('');
 readonly selection=signal<{selectionId:string;scheduleId:string;procedureId:string}|null>(null);
 readonly sampleSet=signal<ReturnType<typeof fullTbSampleSet>|null>(null);
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.key=null;this.pending.set(null);this.notice.set('');this.busy.set(false);this.ready.set(false);
   this.reset();this.selection.set(null);this.sampleSet.set(null);this.scheduleRationale.set('');this.approvalConclusion.set('');
   this.approving.set('');this.schedule.set('');this.procedure.set('');this.threshold.set('');this.tolerable.set('');this.sampleRationale.set('');if(s)void this.restore(s);
  });});
  effect(()=>{this.view.data();untracked(()=>this.reset());});
 }
 reset(){this.reviewed.set(false);this.proof.set(null);}
 chooseApproval(id:string){this.approving.set(id);this.approvalConclusion.set('');this.reset();}
 private async restore(s:string){
  try{
   const d=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
   const key='account-sampling-receipt:'+Array.from(new Uint8Array(d),x=>x.toString(16).padStart(2,'0')).join('');
   if(this.scope()!==s)return;
   const saved=sessionStorage.getItem(key);
   if(saved){if(saved.length>700)throw new Error();this.pending.set(reference(JSON.parse(saved),'retained account sampling request'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Receipt storage is unavailable. Nothing was submitted.');}
 }
 prepareSchedule(){
  const rationale=this.scheduleRationale().trim();
  if(!this.view.data()?.canPrepare||!rationale)return;
  try{void this.previewSchedule('PREPARE','0',prepareFields({rationale},'schedule rationale'),null,()=>this.scheduleRationale().trim()===rationale);}
  catch{this.notice.set('Enter the exact schedule rationale.');}
 }
 prepareApproval(row:ScheduleRow){
  const conclusion=this.approvalConclusion().trim();
  if(!row.canApprove||!this.view.data()?.schedules.includes(row)||!conclusion||this.approving()!==row.scheduleId)return;
  try{void this.previewSchedule('APPROVE','1',approveFields({scheduleId:row.scheduleId,conclusion},'independent approval'),row,()=>
   this.approving()===row.scheduleId&&this.approvalConclusion().trim()===conclusion);}
  catch{this.notice.set('Enter the independent approval conclusion.');}
 }
 private async previewSchedule(action:ScheduleAction,expectedRevision:'0'|'1',fields:Fields,row:ScheduleRow|null,live:()=>boolean){
  const scope=this.scope(),w=this.view.data(),requestId=crypto.randomUUID();
  if(!scope||!w||!this.ready()||this.busy()||this.pending())return;
  this.reset();this.busy.set(true);this.notice.set('');
  try{
   const r=await this.api.command(this.base()+'/preview',{requestId,action,expectedRevision,fields});
   if(this.scope()!==scope||this.view.data()!==w||!live())return;
   if(!r.ok)throw new Error();
   const p=schedulePreview(r.value,'reviewed account balance schedule');
   if(p.requestId!==requestId||p.action!==action||p.expectedRevision!==expectedRevision||p.engagementId!==this.id()||
    p.basis.currency!==w.currency||p.basis.scheduleId!==(row?.scheduleId??null)||!equal(p.fields,fields)||
    row&&(p.basis.datasetId!==row.datasetId||p.basis.sourceDecisionId!==row.sourceDecisionId||p.basis.sourceDigest!==row.sourceDigest||p.basis.rowCount!==row.rowCount))throw new Error();
   this.proof.set({kind:'schedule',data:p,fields});
  }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact accepted-balance schedule preview. Nothing was submitted.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 async prepareSample(){
  const scope=this.scope(),w=this.view.data(),scheduleId=this.schedule(),procedureId=this.procedure(),threshold=this.threshold().trim(),tolerable=this.tolerable().trim(),rationale=this.sampleRationale().trim();
  const row=w?.schedules.find(x=>x.scheduleId===scheduleId&&x.status==='APPROVED');
  if(!scope||!w?.canSample||!row||!w.procedures.some(x=>x.procedureId===procedureId)||!this.ready()||this.busy()||this.pending())return;
  let fields:SampleFields;
  try{fields={procedureId,scheduleId,method:'KEY_ITEM',keyItemThreshold:positiveFixed(threshold,'absolute threshold'),tolerableMisstatement:positiveFixed(tolerable,'tolerable misstatement'),rationale:text(4000)(rationale,'selection rationale'),requestId:crypto.randomUUID()};}
  catch{this.notice.set('Enter positive amounts with exactly six decimals and the selection rationale.');return;}
  this.reset();this.busy.set(true);this.notice.set('');
  try{
   const r=await this.api.command(this.root()+'/fieldwork/sampling/preview',fields);
   if(this.scope()!==scope||this.view.data()!==w||this.schedule()!==scheduleId||this.procedure()!==procedureId||
    this.threshold().trim()!==threshold||this.tolerable().trim()!==tolerable||this.sampleRationale().trim()!==rationale)return;
   if(!r.ok)throw new Error();
   const p=sampleInfo(r.value,'selected account preview');
   if(p.sourceDigest!==row.sourceDigest)throw new Error();
   const outcome=exactOutcome(p.outcome,'deterministic key item counts and amounts',threshold);
   if(outcome.populationCount>row.rowCount)throw new Error();
   this.proof.set({kind:'sample',fields,outcome,previewDigest:p.previewDigest,reviewBasis:p.reviewBasis,sourceDigest:p.sourceDigest});
  }catch{if(this.scope()===scope)this.notice.set('No matching exact key-item preview could be verified. Nothing was submitted.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 private accept(r:Receipt,ref:Reference){
  const status=ref.action==='SAMPLE'?'SUBMITTED':ref.action==='APPROVE'?'APPROVED':'RECONCILED';
  if(!this.key||r.engagementId!==this.id()||r.requestId!==ref.requestId||r.requestHash!==ref.requestHash||r.reviewBasis!==ref.reviewBasis||
     r.action!==ref.action||r.status!==status||ref.scheduleId&&r.scheduleId!==ref.scheduleId||!!r.selectionId!==(ref.action==='SAMPLE'))throw new Error();
  if(r.selectionId&&ref.procedureId){
   this.selection.set({selectionId:r.selectionId,scheduleId:r.scheduleId,procedureId:ref.procedureId});this.sampleSet.set(null);
  }
  sessionStorage.removeItem(this.key);this.pending.set(null);this.approving.set('');this.scheduleRationale.set('');this.approvalConclusion.set('');
  this.notice.set('Verified the original '+(ref.action==='SAMPLE'?'account selection':ref.action==='APPROVE'?'schedule approval':'account schedule')+' receipt.');this.view.reload();
 }
 private async lookup(ref:Reference,s:string,selectionId?:string){
  const reply=await this.api.get(this.base()+'/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,scheduleLookup);
  if(this.scope()!==s)return;
  const r=reply.receipt;if(!r||selectionId&&r.selectionId!==selectionId)throw new Error();
  this.accept(r,ref);
 }
 async execute(){
  const p=this.proof(),scope=this.scope(),key=this.key;
  if(!p||!scope||!key||!this.ready()||this.pending()||this.busy()||!this.reviewed())return;
  const ref:Reference=p.kind==='sample'?{action:'SAMPLE',requestId:p.fields.requestId,requestHash:p.previewDigest,reviewBasis:p.reviewBasis,
    scheduleId:p.fields.scheduleId,procedureId:p.fields.procedureId}:
   {action:p.data.action,requestId:p.data.requestId,requestHash:p.data.requestHash,reviewBasis:p.data.reviewBasis,scheduleId:p.data.basis.scheduleId,procedureId:null};
  try{sessionStorage.setItem(key,JSON.stringify(ref));}catch{this.notice.set('Could not retain a receipt reference. Nothing was submitted.');return;}
  this.pending.set(ref);this.reset();this.busy.set(true);
  try{
   if(p.kind==='sample'){
    const r=await this.api.command(this.root()+'/fieldwork/sampling',{...p.fields,expectedPreviewDigest:p.previewDigest,reviewed:true});
    if(this.scope()!==scope)return;if(!r.ok)throw new Error();
    const ack=sampleAck(r.value,'retained account selection');
    if(ack.previewDigest!==p.previewDigest||ack.populationCount!==p.outcome.populationCount||
       ack.selectedCount!==p.outcome.selectedCount||ack.coveragePercent!==p.outcome.coveragePercent)throw new Error();
    await this.lookup(ref,scope,ack.selectionId);
   }else{
    const r=await this.api.command(this.base()+'/actions',{requestId:p.data.requestId,action:p.data.action,expectedRevision:p.data.expectedRevision,
     fields:p.fields,reviewBasis:p.data.reviewBasis,expectedRequestHash:p.data.requestHash,reviewed:true});
    if(this.scope()!==scope)return;if(!r.ok)throw new Error();
    this.accept(retainedReceipt(r.value,'retained account schedule'),ref);
   }
  }catch{if(this.scope()===scope)this.notice.set('Outcome unconfirmed. Check the original receipt without resending.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 async recover(){
  const r=this.pending(),scope=this.scope();if(!r||!scope||this.busy())return;
  this.busy.set(true);
  try{await this.lookup(r,scope);}
  catch{if(this.scope()===scope)this.notice.set('No exact actor-owned account receipt was verified. Do not resend.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 async loadSampleSet(){
  const s=this.scope(),ref=this.selection();if(!s||!ref||this.busy())return;
  this.busy.set(true);this.sampleSet.set(null);
  try{
   const result=await this.api.get('/api/ui/selections/'+ref.selectionId+'/sample-set?page=1&pageSize=100',(v,p)=>fullTbSampleSet(v,p,ref.selectionId,ref.scheduleId));
   if(this.scope()!==s||this.selection()!==ref)return;
   if(result.engagementId!==this.id()||result.procedureId!==ref.procedureId)throw new Error();
   this.sampleSet.set(result);
  }catch{if(this.scope()===s)this.notice.set('Could not verify the exact retained account selection.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
