import { Component,computed,effect,inject,input,output,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { guid,nullable,obj,oneOf,sha256 } from '../../core/decode';
import { itemLimitationAck,itemLimitationLookup,itemLimitationPreview,limitationAction,recordLimitationFields,reviewLimitationFields,
 type readItemLimitation } from './native-tb-account-sampling-contracts';
type Subset=ReturnType<typeof readItemLimitation>;
type Fields=ReturnType<typeof recordLimitationFields>|ReturnType<typeof reviewLimitationFields>;
type Proof=ReturnType<typeof itemLimitationPreview>&{fields:Fields};
const reference=obj({requestId:guid,requestHash:sha256,reviewBasis:sha256,testId:nullable(guid),action:limitationAction,
 fieldsHash:sha256,status:oneOf('RECORDED','REVIEWED','CHANGES_REQUIRED')});
type Reference=ReturnType<typeof reference>;
const hash=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),
 v=>v.toString(16).padStart(2,'0')).join('');
const canonical=(fields:Fields)=>JSON.stringify(Object.entries(fields).sort(([a],[b])=>a<b?-1:a>b?1:0));
const boundFields=(v:unknown,p:string,action:'RECORD'|'REVIEW')=>action==='RECORD'?recordLimitationFields(v,p):reviewLimitationFields(v,p);

@Component({
 selector:'audit-native-tb-item-limitation',
 imports:[MatButtonModule],
 template:`
<section class="panel" aria-label="Account-balance item limitation">
  <h3>Account-balance limitation</h3>
  <p>Record only the work performed and the limitation or follow-up you actually observed on this account-balance row. This does not record a pass, verify supporting evidence, test transactions, or establish audit clearance.</p>
  <p>Exact sampled row <code>{{itemId()}}</code> · {{amount()}} {{currency()}}.</p>
  @if(current();as item){
    @if(item.limitation;as r){
      <h4>Recorded limitation</h4>
      <p>{{r.workPerformed}}</p><p>Follow-up: {{r.followUp}}</p>
      @if(r.review;as review){
        <p>Independent limitation decision: {{review.decision}}</p>
        @if(review.comment){<p>{{review.comment}}</p>}
        <p>The decision is retained. This view cannot reset or reopen the item.</p>
      }@else if(item.canReviewLimitation&&!pending()){
        <label>Limitation review decision<select #choice aria-label="Limitation review decision" [value]="decision()" (change)="setDecision(choice.value)" [disabled]="busy()">
          <option value="">Choose a decision</option><option value="REVIEWED">Reviewed limitation</option><option value="CHANGES_REQUIRED">Changes required</option>
        </select></label>
        <label>Limitation review comment<textarea #note maxlength="4000" aria-label="Limitation review comment" [value]="comment()" [disabled]="busy()" (input)="comment.set(note.value);reset()"></textarea></label>
        <button matButton type="button" (click)="previewReview()" [disabled]="!ready()||busy()||!decision()||decision()==='CHANGES_REQUIRED'&&!comment().trim()">Preview exact limitation review</button>
      }
    }@else if(item.canRecordLimitation&&!pending()){
      <label>Work actually performed<textarea #work maxlength="4000" aria-label="Work actually performed" [value]="workPerformed()" [disabled]="busy()" (input)="workPerformed.set(work.value);reset()"></textarea></label>
      <label>Limitation and follow-up<textarea #follow maxlength="4000" aria-label="Limitation and follow-up" [value]="followUp()" [disabled]="busy()" (input)="followUp.set(follow.value);reset()"></textarea></label>
      <button matButton type="button" (click)="previewRecord()" [disabled]="!ready()||busy()||!workPerformed().trim()||!followUp().trim()">Preview exact account limitation</button>
    }
  }
  @if(proof();as p){
    <div class="panel" aria-label="Review exact limitation action">
      <h4>{{p.action==='RECORD'?'Review exact limitation':'Review independent limitation decision'}}</h4>
      <p>Source row <code>{{p.sourceRowId}}</code> · {{p.signedAmount}} {{currency()}}.</p>
      <p>Source digest <code>{{p.sourceDigest}}</code>.</p>
      @if(recordProofField(p,'workPerformed');as text){<p>{{text}}</p>}
      @if(recordProofField(p,'followUp');as text){<p>Follow-up: {{text}}</p>}
      @if(reviewProofField(p,'decision');as decision){<p>{{decision}}</p>}
      @if(reviewProofField(p,'comment');as text){<p>{{text}}</p>}
      <label><input type="checkbox" #ok [checked]="reviewed()" (change)="reviewed.set(ok.checked)" /> I reviewed this exact row and limitation action.</label>
      <button matButton type="button" [disabled]="!reviewed()||busy()" (click)="execute()">{{p.action==='RECORD'?'Record reviewed account limitation':'Record independent limitation review'}}</button>
    </div>
  }
  @if(pending()){
    <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original limitation receipt</button>
  }
  <p role="status">{{notice()}}</p>
</section>
 `,
})
export class NativeTbItemLimitation {
 readonly engagementId=input.required<string>();readonly selectionId=input.required<string>();readonly itemId=input.required<string>();
 readonly sourceRowId=input.required<string>();readonly sourceDigest=input.required<string>();
 readonly amount=input.required<string>();readonly currency=input.required<string>();
 readonly current=input.required<Subset>();
 readonly refresh=output<string>();
 private readonly api=inject(Api);private readonly session=inject(SessionService);
 private readonly scope=computed(()=>{
  const a=this.session.current();return a?.staff&&this.current().nativeTbItemLimitationOnly?
   JSON.stringify([this.engagementId(),this.selectionId(),this.itemId(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 readonly pending=signal<Reference|null>(null);readonly proof=signal<Proof|null>(null);readonly notice=signal('');
 readonly ready=signal(false);readonly busy=signal(false);readonly reviewed=signal(false);
 readonly workPerformed=signal('');readonly followUp=signal('');readonly comment=signal('');
 readonly decision=signal<'REVIEWED'|'CHANGES_REQUIRED'|''>('');
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.key=null;this.pending.set(null);this.notice.set('');this.ready.set(false);this.busy.set(false);
   this.workPerformed.set('');this.followUp.set('');this.comment.set('');this.decision.set('');this.reset();if(s)void this.restore(s);
  });});
  effect(()=>{this.current();this.sourceDigest();untracked(()=>this.reset());});
 }
 recordProofField(p:Proof,k:'workPerformed'|'followUp'){return 'workPerformed' in p.fields?p.fields[k]:null;}
 reviewProofField(p:Proof,k:'decision'|'comment'){return 'decision' in p.fields?p.fields[k]:null;}
 setDecision(d:string){if(d===''||d==='REVIEWED'||d==='CHANGES_REQUIRED'){this.decision.set(d);this.reset();}}
 reset(){this.proof.set(null);this.reviewed.set(false);}
 private async restore(s:string){
  try{
   const key='tb-account-limitation:'+await hash(s);
   if(this.scope()!==s)return;
   const saved=sessionStorage.getItem(key);
   if(saved){if(saved.length>800)throw new Error();this.pending.set(reference(JSON.parse(saved),'limitation recovery reference'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Receipt storage unavailable. Nothing was submitted.');}
 }
 private route(action:'RECORD'|'REVIEW',testId:string|null,commit:boolean){
  return action==='RECORD'?'/api/ui/selection-items/'+this.itemId()+(commit?'/tests':'/native-test'):
    '/api/ui/item-tests/'+testId+(commit?'/review':'/native-review');
 }
 previewRecord(){
  if(!this.current().canRecordLimitation||this.current().limitation)return;
  const workPerformed=this.workPerformed().trim(),followUp=this.followUp().trim();
  try{
   const fields=recordLimitationFields({workPerformed,followUp,result:'LIMITATION',evidenceReferences:[],exceptionAmount:null,contradictoryEvidence:null},'account limitation fields');
   void this.prepare('RECORD',null,fields,()=>this.workPerformed().trim()===workPerformed&&this.followUp().trim()===followUp);
  }catch{this.notice.set('Enter the work actually performed and the specific limitation and follow-up.');}
 }
 previewReview(){
  const record=this.current().limitation,decision=this.decision(),comment=this.comment().trim()||null;
  if(!this.current().canReviewLimitation||!record||record.status!=='RECORDED'||!decision||decision==='CHANGES_REQUIRED'&&!comment)return;
  try{const fields=reviewLimitationFields({decision,comment},'limitation review fields');
   void this.prepare('REVIEW',record.testId,fields,()=>this.decision()===decision&&(this.comment().trim()||null)===comment);
  }catch{this.notice.set('Enter the exact limitation review decision.');}
 }
 private matchesBasis(p:{engagementId:string;selectionId:string;selectionItemId:string;sourceRowId:string;signedAmount:string;sourceDigest:string}){
  return p.engagementId===this.engagementId()&&p.selectionId===this.selectionId()&&p.selectionItemId===this.itemId()&&
   p.sourceRowId===this.sourceRowId()&&p.signedAmount===this.amount()&&p.sourceDigest===this.sourceDigest();
 }
 private async prepare(action:'RECORD'|'REVIEW',testId:string|null,fields:Fields,live:()=>boolean){
  const s=this.scope(),item=this.current(),requestId=crypto.randomUUID(),expectedRevision=action==='RECORD'?'0':'1';
  if(!s||!this.ready()||this.pending()||this.busy())return;
  this.reset();this.busy.set(true);this.notice.set('');
  try{
   const r=await this.api.command(this.route(action,testId,false)+'/preview',{...fields,requestId,expectedRevision});
   if(this.scope()!==s||this.current()!==item||!live())return;
   if(!r.ok)throw new Error();
   const p=itemLimitationPreview(r.value,'exact limitation preview');
   if(!this.matchesBasis(p)||p.requestId!==requestId||p.expectedRevision!==expectedRevision||p.action!==action||
     p.testId!==testId||canonical(boundFields(p.fields,'reviewed limitation fields',action))!==canonical(fields))throw new Error();
   this.proof.set({...p,fields});
  }catch{if(this.scope()===s)this.notice.set('Could not verify the exact limitation action. Nothing was submitted.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 private async lookup(ref:Reference,s:string,ack?:string){
  const lookup=await this.api.get(this.route(ref.action,ref.testId,false)+'/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,itemLimitationLookup);
  if(this.scope()!==s)return;
  const r=lookup.receipt;
  if(!r||!this.matchesBasis(r)||r.actorUserId!==this.session.current()?.userId||r.requestId!==ref.requestId||
    r.requestHash!==ref.requestHash||r.reviewBasis!==ref.reviewBasis||r.action!==ref.action||r.status!==ref.status||
    r.revision!==(ref.action==='RECORD'?'1':'2')||ref.testId&&r.testId!==ref.testId||ack&&r.testId!==ack||!this.key)throw new Error();
  const fieldsHash=await hash(canonical(boundFields(r.fields,'retained limitation fields',r.action)));
  if(this.scope()!==s)return;
  if(fieldsHash!==ref.fieldsHash)throw new Error();
  sessionStorage.removeItem(this.key);this.pending.set(null);this.notice.set('Verified the original '+(r.action==='RECORD'?'account limitation':'independent limitation review')+' receipt.');
  this.refresh.emit(this.notice());
 }
 async execute(){
  const p=this.proof(),s=this.scope(),key=this.key,item=this.current();
  if(!p||!s||!key||!this.ready()||this.pending()||this.busy()||!this.reviewed()||!this.matchesBasis(p))return;
  this.busy.set(true);this.reset();
  try{
   const ref:Reference={requestId:p.requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,testId:p.testId,action:p.action,
    fieldsHash:await hash(canonical(p.fields)),status:'decision' in p.fields?p.fields.decision:'RECORDED'};
   if(this.scope()!==s||this.current()!==item||!this.matchesBasis(p))return;
   sessionStorage.setItem(key,JSON.stringify(ref));this.pending.set(ref);
   const r=await this.api.command(this.route(p.action,p.testId,true),{...p.fields,requestId:p.requestId,
    expectedRevision:p.expectedRevision,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true});
   if(this.scope()!==s)return;
   if(!r.ok||p.action==='REVIEW'&&r.value!==true)throw new Error();
   await this.lookup(ref,s,p.action==='RECORD'?itemLimitationAck(r.value,'original limitation acknowledgement').auditItemTestId:undefined);
  }catch{if(this.scope()===s)this.notice.set(this.pending()?'Outcome unconfirmed. Check the original receipt without resending.':'Could not retain a receipt reference. Nothing was submitted.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async recover(){
  const ref=this.pending(),s=this.scope();if(!ref||!s||this.busy())return;
  this.busy.set(true);
  try{await this.lookup(ref,s);}
  catch{if(this.scope()===s)this.notice.set('No actor-owned limitation receipt could be verified. Do not resend.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
