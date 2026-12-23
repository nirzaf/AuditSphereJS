import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { NativeTbItemLimitation } from './native-tb-item-limitation';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,nat,nullable,obj,sha256 } from '../../core/decode';
import { fixed,reviewAck,reviewPreview,reviewReceiptLookup,scopedTbSampleSet,selectionDecision,text } from './native-tb-account-sampling-contracts';
const pendingRef=obj({requestId:guid,requestHash:sha256,reviewBasis:sha256,decision:selectionDecision,
 sourceDigest:sha256,selectedCount:nat,selectedSignedTotal:fixed,commentSha256:nullable(sha256)});
type Pending=ReturnType<typeof pendingRef>;
type Preview=ReturnType<typeof reviewPreview>;
const digestText=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),
 x=>x.toString(16).padStart(2,'0')).join('');

@Component({
 imports:[MatButtonModule,NativeTbItemLimitation,...SHARED],
 template:`
 <audit-page-header title="Review account-balance selection" description="Independent review covers only this recorded account-balance selection. It does not test any item, perform cut-off work, or establish audit clearance." />
 <button matButton type="button" (click)="view.reload()" [disabled]="busy()">Refresh retained account selection</button>
 <audit-state [loading]="view.loading()" [error]="view.error()" label="exact retained account balance selection" />
 @if(view.data();as x){
   <section class="panel" aria-label="Exact recorded account balance selection">
     <h2>{{x.status}}</h2>
     <p>{{x.selectedCount}} selected account rows · signed total {{x.selectedSignedTotal}}. General item testing, cut-off and subsequent matching are unavailable. Any separately listed limitation is a recorded scope restriction only.</p>
     <p>Procedure <code>{{x.procedureId}}</code> · accepted schedule <code>{{x.scheduleId}}</code>.</p>
     <p>{{x.rationale}}</p>@if(x.tolerableMisstatement;as tm){<p>Tolerable misstatement {{tm}}</p>}
     <ul>@for(row of x.items;track row.selectionItemId){
       <li [attr.data-source-row-id]="row.sourceRowId" [attr.data-selection-item-id]="row.selectionItemId">{{row.stableRowId}} · {{row.signedAmount}} {{row.currency}}
         @if(row.nativeTbItemLimitationOnly && x.status==='REVIEWED'){
           <button matButton type="button" (click)="openLimitation(row.selectionItemId)" [disabled]="limitationItem()===row.selectionItemId">Open account-balance limitation</button>
           @if(limitationItem()===row.selectionItemId){
             <audit-native-tb-item-limitation [engagementId]="x.engagementId" [selectionId]="x.selectionId" [itemId]="row.selectionItemId"
               [sourceRowId]="row.sourceRowId" [sourceDigest]="x.sourceDigest" [amount]="row.signedAmount" [currency]="row.currency" [current]="row"
               (refresh)="refreshLimitation($event)" />
           }
         }
       </li>
     }</ul>
     @if(x.selectionReview;as retained){
       <h3>Recorded independent decision · {{retained.decision}}</h3>
       @if(retained.comment){<p>{{retained.comment}}</p>}
       <p>This decision is terminal here. This view cannot reset or reopen the selection.</p>
     }@else if(x.canReview&&!pending()){
       <label>Selection decision<select #d aria-label="Selection decision" [value]="decision()" (change)="choose(d.value)" [disabled]="busy()">
         <option value="">Select a decision</option><option value="REVIEWED">Reviewed selection</option><option value="CHANGES_REQUIRED">Changes required</option>
       </select></label>
       <label>Review comment<textarea #note aria-label="Review comment" rows="3" maxlength="4000" [value]="comment()" [disabled]="busy()" (input)="comment.set(note.value);reset()"></textarea></label>
       <p>A reason is required for Changes required. It records a terminal decision here; it does not reopen this selection.</p>
       <button matButton type="button" (click)="prepare()" [disabled]="busy()||!ready()||!decision()||decision()==='CHANGES_REQUIRED'&&!comment().trim()">Preview exact independent selection review</button>
     }
   </section>
 }
 @if(proof();as p){
   <section class="panel" aria-label="Reviewed exact account selection decision">
    <h2>{{p.decision}}</h2>
    <p>Selection <code>{{p.selectionId}}</code> · {{p.selectedCount}} selected balance rows · signed total {{p.selectedSignedTotal}}.</p>
    <p>Source digest <code>{{p.sourceDigest}}</code>.</p>
    @if(p.comment){<p>{{p.comment}}</p>}
    <p>This decision applies to the selection only. It does not perform or review an item test.</p>
    <label><input type="checkbox" #ok [checked]="reviewed()" (change)="reviewed.set(ok.checked)" /> I reviewed the exact selection, source and decision.</label>
    <button matButton type="button" (click)="execute()" [disabled]="!reviewed()||busy()">Record independent selection decision</button>
   </section>
 }
 @if(pending()){
   <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original selection review receipt</button>
 }
 <p role="status">{{notice()}}</p><p role="status">{{limitationNotice()}}</p>
 `,
})
export class NativeTbSelectionReview {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 readonly engagementId=routeGuid();
 readonly selectionId=routeGuid('selectionId');
 private readonly scope=computed(()=>{
  const a=this.session.current();return this.engagementId()&&this.selectionId()&&a?.staff?
   JSON.stringify([this.engagementId(),this.selectionId(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 private readonly base=computed(()=>'/api/ui/selections/'+this.selectionId());
 readonly view=this.api.resource(()=>this.scope()?this.base()+'/sample-set?page=1&pageSize=100':null,(v,p)=>{
  const engagementId=this.engagementId(),selectionId=this.selectionId();
  if(!engagementId||!selectionId)throw new Error('Selection scope changed');
  return scopedTbSampleSet(v,p,{engagementId,selectionId});
 });
 readonly limitationItem=signal('');readonly limitationNotice=signal('');
 readonly decision=signal<'REVIEWED'|'CHANGES_REQUIRED'|''>('');
 readonly comment=signal('');readonly busy=signal(false);readonly ready=signal(false);readonly reviewed=signal(false);
 readonly pending=signal<Pending|null>(null);readonly proof=signal<Preview|null>(null);readonly notice=signal('');
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.key=null;this.pending.set(null);this.notice.set('');this.busy.set(false);this.ready.set(false);
   this.reset();this.limitationItem.set('');this.limitationNotice.set('');this.decision.set('');this.comment.set('');if(s)void this.restore(s);
  });});
  effect(()=>{this.view.data();untracked(()=>this.reset());});
 }
 openLimitation(id:string){
  if(this.view.data()?.status==='REVIEWED'&&this.view.data()?.items.some(r=>r.selectionItemId===id&&r.nativeTbItemLimitationOnly)){
    this.limitationItem.set(id);this.limitationNotice.set('');
  }
 }
 refreshLimitation(verified:string){this.limitationNotice.set(verified);this.view.reload();}
 reset(){this.proof.set(null);this.reviewed.set(false);}
 choose(d:string){if(d===''||d==='REVIEWED'||d==='CHANGES_REQUIRED'){this.decision.set(d);this.reset();}}
 private async restore(s:string){
  try{
   const key='tb-selection-review:'+await digestText(s);
   if(this.scope()!==s)return;
   const saved=sessionStorage.getItem(key);
   if(saved){if(saved.length>900)throw new Error();this.pending.set(pendingRef(JSON.parse(saved),'selection review recovery reference'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Receipt storage unavailable. Nothing was submitted.');}
 }
 async prepare(){
  const scope=this.scope(),set=this.view.data(),decision=this.decision(),comment=this.comment().trim()||null,requestId=crypto.randomUUID();
  if(!scope||!set?.canReview||set.status!=='SUBMITTED'||!decision||decision==='CHANGES_REQUIRED'&&!comment||
    !this.ready()||this.pending()||this.busy())return;
  if(comment){try{text(4000)(comment,'review comment');}catch{return;}}
  this.reset();this.notice.set('');this.busy.set(true);
  try{
   const r=await this.api.command(this.base()+'/native-review/preview',{requestId,decision,comment,expectedRevision:'1'});
   if(this.scope()!==scope||this.view.data()!==set||this.decision()!==decision||(this.comment().trim()||null)!==comment)return;
   if(!r.ok)throw new Error();
   const p=reviewPreview(r.value,'exact selection review preview');
   if(p.requestId!==requestId||p.selectionId!==set.selectionId||p.decision!==decision||p.comment!==comment||
     p.selectedCount!==set.selectedCount||p.selectedSignedTotal!==set.selectedSignedTotal||p.sourceDigest!==set.sourceDigest)throw new Error();
   this.proof.set(p);
  }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact selection decision. Nothing was submitted.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 private async lookup(ref:Pending,s:string){
  const r=await this.api.get(this.base()+'/native-review/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,reviewReceiptLookup);
  if(this.scope()!==s)return;
  const q=r.receipt;
  if(!q||q.engagementId!==this.engagementId()||q.selectionId!==this.selectionId()||q.reviewerUserId!==this.session.current()?.userId||
     q.requestId!==ref.requestId||q.requestHash!==ref.requestHash||q.reviewBasis!==ref.reviewBasis||q.sourceDigest!==ref.sourceDigest||
     q.selectedCount!==ref.selectedCount||q.selectedSignedTotal!==ref.selectedSignedTotal||q.decision!==ref.decision||!this.key)throw new Error();
  const comment=q.comment===null?null:await digestText(q.comment);
  if(this.scope()!==s)return;
  if(comment!==ref.commentSha256)throw new Error();
  sessionStorage.removeItem(this.key);this.pending.set(null);this.decision.set('');this.comment.set('');
  this.notice.set('Verified the original independent selection review receipt.');this.view.reload();
 }
 async execute(){
  const p=this.proof(),s=this.scope(),key=this.key,set=this.view.data();
  if(!p||!s||!key||!set?.canReview||set.status!=='SUBMITTED'||p.sourceDigest!==set.sourceDigest||!this.ready()||this.pending()||this.busy()||!this.reviewed())return;
  this.busy.set(true);this.reset();
  try{
   const ref:Pending={requestId:p.requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,decision:p.decision,sourceDigest:p.sourceDigest,
     selectedCount:p.selectedCount,selectedSignedTotal:p.selectedSignedTotal,commentSha256:p.comment===null?null:await digestText(p.comment)};
   if(this.scope()!==s||this.view.data()!==set)return;
   sessionStorage.setItem(key,JSON.stringify(ref));this.pending.set(ref);
   const r=await this.api.command(this.base()+'/review',{requestId:p.requestId,decision:p.decision,comment:p.comment,expectedRevision:p.expectedRevision,
      reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true});
   if(this.scope()!==s)return;if(!r.ok)throw new Error();
   const ack=reviewAck(r.value,'selection review acknowledgement');
   if(ack.selectionId!==p.selectionId||ack.status!==p.decision||ack.selectedCount!==p.selectedCount||ack.selectedSignedTotal!==p.selectedSignedTotal)throw new Error();
   await this.lookup(ref,s);
  }catch{if(this.scope()===s)this.notice.set(this.pending()?'Outcome unconfirmed. Check the original receipt without resending.':'Could not retain a receipt reference. Nothing was submitted.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async recover(){
  const ref=this.pending(),s=this.scope();if(!ref||!s||this.busy())return;
  this.busy.set(true);
  try{await this.lookup(ref,s);}
  catch{if(this.scope()===s)this.notice.set('No exact actor-owned review receipt was verified. Do not resend.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
