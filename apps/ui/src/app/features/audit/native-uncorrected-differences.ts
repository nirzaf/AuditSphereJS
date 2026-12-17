import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { NativeUncorrectedAggregate } from './native-uncorrected-aggregate';
import { guid,nullable,obj,sha256 } from '../../core/decode';
import { declareFields,differenceAction,differenceLookup,differencePreview,differenceRead,differenceReceipt,differenceRevision,evaluateFields,ratifyFields,
 type DifferenceAction,type DifferenceRow } from './native-uncorrected-differences-contracts';
type Fields=Record<string,string|null>;
type Proof={action:DifferenceAction;fields:Fields;target:string|null;expectedRevision:'0'|'1';requestId:string;requestHash:string;reviewBasis:string};
const reference=obj({requestId:guid,requestHash:sha256,reviewBasis:sha256,action:differenceAction,target:nullable(guid),expectedRevision:differenceRevision});
type Reference=ReturnType<typeof reference>;
type Receipt=ReturnType<typeof differenceReceipt>;
const equal=(x:unknown,fields:Fields)=>x!==null&&typeof x==='object'&&Object.keys(x).length===Object.keys(fields).length&&
 Object.entries(fields).every(([k,v])=>(x as Fields)[k]===v);
const start=()=>({accountArea:'',differenceType:'',description:'',amount:'',qualitativeConcerns:''});
@Component({
 imports:[MatButtonModule,NativeUncorrectedAggregate,...SHARED],
 template:`
 <audit-page-header title="Recorded uncorrected audit differences" description="This is an uncorrected, staff-declared subset only. It does not post or correct a journal, determine immateriality or establish audit clearance." />
 <button matButton type="button" (click)="view.reload()" [disabled]="busy()">Refresh recorded differences</button>
 <audit-state [loading]="view.loading()" [error]="view.error()" label="current uncorrected difference records" />
 @if(view.data();as v){
   @if(v.planning;as planning){
     <section class="panel" aria-label="Current materiality approval basis">
       <h2>Current materiality approval basis</h2><p>Assessment <code>{{planning.materialityAssessmentId}}</code>.</p>
       @if(planning.ratificationId){
         <p>Partner ratification was recorded. Its current authority is checked again for aggregate review.</p>
       }@else if(planning.canRatify&&!pending()){
         <label>Partner ratification rationale<textarea aria-label="Partner ratification rationale" #why maxlength="4000" [disabled]="busy()" [value]="rationale()" (input)="rationale.set(why.value);reset()"></textarea></label>
         <button matButton type="button" (click)="ratify()" [disabled]="!ready()||busy()||!rationale().trim()">Preview exact materiality ratification</button>
       }@else{ <p>No current Partner ratification is recorded here.</p> }
     </section>
   }
   @if(v.canDeclare&&!pending()){
     <section class="panel" aria-label="Declare uncorrected difference">
       <h2>Declare an uncorrected difference</h2>
       <form (submit)="$event.preventDefault();declare()">
         <fieldset [disabled]="busy()">
           <label>Recorded area code <input #area aria-label="Recorded area code" [value]="draft().accountArea" (input)="edit('accountArea',area.value)" maxlength="80" required /></label>
           <label>Recorded difference type <input #kind aria-label="Recorded difference type" [value]="draft().differenceType" (input)="edit('differenceType',kind.value)" maxlength="80" required /></label>
           <label>Description <textarea #desc aria-label="Difference description" [value]="draft().description" (input)="edit('description',desc.value)" maxlength="4000" required></textarea></label>
           <label>Signed amount <input #amount aria-label="Signed difference amount" type="text" inputmode="decimal" [value]="draft().amount" (input)="edit('amount',amount.value)" maxlength="23" required /></label>
           <p>{{v.currency}} · enter a nonzero amount with exactly six decimals.</p>
           <label>Qualitative concerns (optional) <textarea #concerns aria-label="Qualitative concerns" [value]="draft().qualitativeConcerns" (input)="edit('qualitativeConcerns',concerns.value)" maxlength="4000"></textarea></label>
         </fieldset>
         <button matButton type="submit" [disabled]="!ready()||busy()">Preview exact declaration</button>
       </form>
     </section>
   }
   <section class="panel" aria-label="Recorded difference population">
     <h2>Recorded uncorrected differences</h2>
     @for(r of v.items;track r.id){
       <article [attr.data-difference-id]="r.id"><h3>{{r.description}}</h3>
         <p>{{r.accountArea}} · {{r.differenceType}} · {{r.amount}} {{r.currency}} · {{r.status}} · revision {{r.revision}}</p>
         @if(r.qualitativeConcerns){<p>Recorded qualitative concerns: {{r.qualitativeConcerns}}</p>}
         @if(r.evaluation){<p>Recorded evaluation: {{r.evaluation}}</p>}
         @if(r.canEvaluate&&!pending()){
           @if(selected()===r.id){
             <label>Evaluation rationale<textarea aria-label="Evaluation rationale" #evaluationInput [value]="evaluation()" maxlength="4000" [disabled]="busy()" (input)="evaluation.set(evaluationInput.value);reset()"></textarea></label>
             <button matButton type="button" (click)="evaluate(r)" [disabled]="!ready()||busy()||!evaluation().trim()">Preview independent evaluation</button>
           }@else{
             <button matButton type="button" (click)="choose(r.id)" [disabled]="!ready()||busy()">Prepare an independent evaluation</button>
           }
         }
       </article>
     }@empty{<p>No eligible uncorrected differences are recorded in this subset. This does not establish absence of audit differences.</p>}
   </section>
   @if(v.nativeAggregateAvailable){
     <button matButton type="button" (click)="aggregateOpen.set(true)" [disabled]="aggregateOpen()">Open aggregate assessments</button>
     @if(aggregateOpen() && id(); as engagement){<audit-native-uncorrected-aggregate [engagementId]="engagement" />}
   }
 }
 @if(proof();as p){
   <section class="panel" aria-label="Reviewed exact difference action">
     <h2>{{label(p.action)}}</h2>
     @if(p.action==='DECLARE'){
       <p>{{p.fields['accountArea']}} · {{p.fields['differenceType']}} · {{p.fields['amount']}} {{p.fields['currency']}}.</p>
       @if(p.fields['qualitativeConcerns']){<p>Recorded qualitative concerns: {{p.fields['qualitativeConcerns']}}</p>}
     }
     @if(p.target){<p>Exact record <code>{{p.target}}</code> · expected revision {{p.expectedRevision}}.</p>}
     <p>{{p.fields['description']||p.fields['evaluation']||p.fields['rationale']}}</p>
     <label><input #assent type="checkbox" [checked]="reviewed()" (change)="reviewed.set(assent.checked)" /> I reviewed this exact record and action.</label>
     <button matButton type="button" (click)="execute()" [disabled]="busy()||!reviewed()">Record {{label(p.action)}}</button>
   </section>
 }
 @if(pending()){
   <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original difference receipt</button>
 }
 <p role="status">{{notice()}}</p>
 `,
})
export class NativeUncorrectedDifferences {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 readonly id=routeGuid();
 private readonly scope=computed(()=>{
  const a=this.session.current();return this.id()&&a?.staff?JSON.stringify([this.id(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 private readonly base=computed(()=>'/api/ui/engagements/'+this.id()+'/native-audit-differences');
 readonly view=this.api.resource(()=>this.scope()?this.base():null,(v,p)=>{
  const x=differenceRead(v,p);if(x.engagementId!==this.id())throw new Error('Wrong engagement');return x;
 });
 readonly draft=signal(start());
 readonly aggregateOpen=signal(false);
 readonly rationale=signal('');readonly evaluation=signal('');readonly selected=signal<string|null>(null);
 readonly ready=signal(false);readonly busy=signal(false);readonly reviewed=signal(false);
 readonly pending=signal<Reference|null>(null);readonly proof=signal<Proof|null>(null);readonly notice=signal('');
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.key=null;this.pending.set(null);this.notice.set('');this.busy.set(false);this.ready.set(false);
    this.reset();this.aggregateOpen.set(false);this.draft.set(start());this.rationale.set('');this.evaluation.set('');this.selected.set(null);if(s)void this.restore(s);
  });});
  effect(()=>{this.view.data();untracked(()=>this.reset());});
 }
 private async restore(s:string){
  try{
   const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s));
   const key='difference-receipt:'+Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
   if(this.scope()!==s)return;
   const saved=sessionStorage.getItem(key);
   if(saved){if(saved.length>500)throw new Error();this.pending.set(reference(JSON.parse(saved),'retained difference reference'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Receipt storage unavailable. No action was submitted.');}
 }
 label(a:DifferenceAction){return a==='DECLARE'?'reviewed declaration':a==='EVALUATE'?'independent evaluation':'Partner materiality ratification';}
 reset(){this.proof.set(null);this.reviewed.set(false);}
 edit(k:keyof ReturnType<typeof start>,v:string){this.draft.update(x=>({...x,[k]:v}));this.reset();}
 choose(id:string){this.selected.set(id);this.evaluation.set('');this.reset();}
 declare(){
  const w=this.view.data(),raw=this.draft();if(!w?.canDeclare)return;
  try{const fields=declareFields({accountArea:raw.accountArea.trim().toUpperCase(),differenceType:raw.differenceType.trim().toUpperCase(),
    description:raw.description.trim(),amount:raw.amount.trim(),currency:w.currency,qualitativeConcerns:raw.qualitativeConcerns.trim()||null},'declaration fields');
   void this.prepare('DECLARE','0',fields,null,()=>this.draft()===raw);
  }catch{this.notice.set('Enter a recorded area, type, description and nonzero signed amount with exactly six decimals.');}
 }
 evaluate(r:DifferenceRow){
  const text=this.evaluation().trim();
  if(!this.view.data()?.items.includes(r)||!r.canEvaluate||r.revision!=='1'||!text||this.selected()!==r.id)return;
  try{const fields=evaluateFields({differenceId:r.id,evaluation:text},'evaluation fields');
   void this.prepare('EVALUATE','1',fields,r.id,()=>this.selected()===r.id&&this.evaluation().trim()===text);
  }catch{this.notice.set('Enter the evaluation rationale.');}
 }
 ratify(){
  const p=this.view.data()?.planning,text=this.rationale().trim();
  if(!p?.canRatify||p.ratificationId||!text)return;
  try{const fields=ratifyFields({materialityAssessmentId:p.materialityAssessmentId,rationale:text},'ratification fields');
   void this.prepare('RATIFY_MATERIALITY','0',fields,p.materialityAssessmentId,()=>this.rationale().trim()===text);
  }catch{this.notice.set('Enter the Partner ratification rationale.');}
 }
 private async prepare(action:DifferenceAction,expectedRevision:'0'|'1',fields:Fields,target:string|null,current:()=>boolean){
  const scope=this.scope(),view=this.view.data(),requestId=crypto.randomUUID();
  if(!scope||!view||!this.ready()||this.busy()||this.pending())return;
  this.reset();this.busy.set(true);this.notice.set('');
  try{
   const r=await this.api.command(this.base()+'/preview',{action,expectedRevision,fields,requestId});
   if(this.scope()!==scope||this.view.data()!==view||!current())return;
   if(!r.ok)throw new Error();
   const p=differencePreview(r.value,'exact difference preview');
   if(p.action!==action||p.expectedRevision!==expectedRevision||p.requestId!==requestId||p.engagementId!==this.id()||
     p.blockers.length||!equal(p.fields,fields))throw new Error();
   this.proof.set({action,expectedRevision,fields,target,requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis});
  }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact preview. No action was submitted.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 private accept(r:Receipt,ref:Reference){
  const rev=ref.action==='EVALUATE'?'2':'1';
  const status=ref.action==='DECLARE'?'RECORDED':ref.action==='EVALUATE'?'EVALUATED':'MATERIALITY_RATIFIED';
  if(!this.key||r.engagementId!==this.id()||r.requestId!==ref.requestId||r.requestHash!==ref.requestHash||r.reviewBasis!==ref.reviewBasis||
    r.action!==ref.action||r.status!==status||r.revision!==rev||
    (ref.action==='DECLARE'?!r.differenceId:ref.action==='EVALUATE'?r.differenceId!==ref.target:r.differenceId!==null))throw new Error();
  sessionStorage.removeItem(this.key);this.pending.set(null);this.draft.set(start());this.selected.set(null);
  this.rationale.set('');this.evaluation.set('');this.notice.set('Verified the original '+this.label(r.action)+' receipt.');this.view.reload();
 }
 async execute(){
  const p=this.proof(),s=this.scope(),key=this.key;
  if(!p||!s||!key||!this.ready()||this.pending()||this.busy()||!this.reviewed())return;
  const ref={requestId:p.requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,action:p.action,target:p.target,expectedRevision:p.expectedRevision};
  try{sessionStorage.setItem(key,JSON.stringify(ref));}catch{this.notice.set('Could not retain a receipt reference. Nothing was submitted.');return;}
  this.pending.set(ref);this.reset();this.busy.set(true);
  try{
   const r=await this.api.command(this.base()+'/actions',{requestId:p.requestId,action:p.action,expectedRevision:p.expectedRevision,fields:p.fields,
     reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true});
   if(this.scope()!==s)return;
   if(!r.ok)throw new Error();this.accept(differenceReceipt(r.value,'difference receipt'),ref);
  }catch{if(this.scope()===s)this.notice.set('Outcome unconfirmed. Check the original receipt without resending.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async recover(){
  const ref=this.pending(),s=this.scope();if(!ref||!s||this.busy())return;
  this.busy.set(true);
  try{
   const r=await this.api.get(this.base()+'/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,differenceLookup);
   if(this.scope()!==s)return;
   if(!r.receipt)throw new Error();this.accept(r.receipt,ref);
  }catch{if(this.scope()===s)this.notice.set('No exact actor-owned receipt verified. Do not resend.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
