import {Component,DestroyRef,effect,inject,signal,untracked} from '@angular/core';
import {FormControl,ReactiveFormsModule} from '@angular/forms';
import {MatButtonModule} from '@angular/material/button';
import {Api,routeGuid} from '../../core/api';
import {decode} from '../../core/decode';
import {SessionService} from '../../core/session';
import {TabDrafts,type DraftScope} from '../../core/tab-drafts';
import {SHARED} from '../../core/ui';
import {verifiedSimulatedPbcBytes} from './native-simulated-pbc-pdf';
import {allowedAction,exactScope,pbcSimulationState,sameBasis,type SimulatedPbcState,
 readPreview,readReceipt,readLookup,pendingDecoder,matchReceipt,type ReviewPending,type PreviewFields,type SimulationPreview} from './native-simulated-pbc-contracts';

const base=(id:string)=>'/api/ui/pbc-requests/'+id;
const transfer=(id:string)=>base(id)+'/local-transfer';

@Component({selector:'audit-native-simulated-pbc-review',imports:[ReactiveFormsModule,MatButtonModule,...SHARED],template:`
 <audit-page-header title="Simulated PDF evidence review" eyebrow="Engagement documents"
   description="Only the exact local simulation copy is in scope. No external transfer, provider verification, release or downstream audit clearance is available here." />
 <audit-state [loading]="resource.loading()" [error]="resource.error()" label="the current scoped simulated transfer" />
 @if (currentState();as u) {
   <section class="panel" aria-label="Exact simulated PDF transfer">
     <h2>{{u.fileName}}</h2>
     <p>Simulation only · {{u.byteCount}} bytes · upload {{u.uploadId}} revision {{u.uploadRevision}}</p>
     <p>Content SHA-256 <code>{{u.contentSha256}}</code></p>
     <p>Request state <strong>{{u.state}}</strong> · request revision {{u.revision}}</p>
     @if(u.verification){<p>Independent local simulation verification is retained for this exact PDF.</p>}
     @if(u.state==='STAGED'){<p>Local staging alone is not evidence received, under review, or accepted.</p>}
     @if(u.state==='ACCEPTED'){<p>The assigned reviewer accepted only this exact simulation copy.</p>}
     @if(pending()){
       <p>Read the retained decision and current exact state. Do not send the action again.</p>
       <button matButton [disabled]="busy()" (click)="recover()">Check recorded simulation decision</button>
     } @else if(action(u);as a){
       <button matButton type="button" [disabled]="busy() || !!proof()" (click)="download()">Download exact PDF for review</button>
       @if(bytesReviewed()){
         <p>Downloaded bytes matched the exact PDF digest. Read the saved PDF before continuing.</p>
         <label><input type="checkbox" [formControl]="assent" /> I opened and reviewed this exact PDF for the displayed request and revision.</label>
         <button matButton type="button" [disabled]="busy() || !assent.value || !!proof()" (click)="preview()">{{labels[a].preview}}</button>
       }
     }
   </section>
   @if(proof();as p){
      <section class="panel" aria-label="Reviewed simulation transition">
        <h3>Review exact transition</h3><p>{{labels[p.action].description}}</p>
        <p>Exact request revision {{u.revision}} · verified PDF SHA-256 <code>{{u.contentSha256}}</code></p>
        <button matButton="filled" [disabled]="busy() || !assent.value" (click)="commit()">{{labels[p.action].execute}}</button>
        <button matButton [disabled]="busy()" (click)="resetReview()">Cancel reviewed transition</button>
      </section>
   }
 }
 <audit-command-message [failed]="failed()" [message]="message()" />
`,styles:['p,code{overflow-wrap:anywhere}']})
export class NativeSimulatedPbcReview {
 private readonly api=inject(Api);private readonly session=inject(SessionService);private readonly drafts=inject(TabDrafts);
 private readonly engagementId=routeGuid();private readonly requestId=routeGuid('requestId');
 readonly resource=this.api.resource(()=>{const id=this.requestId();return this.engagementId()&&id?transfer(id):null;},
  pbcSimulationState,'An exact current staff-authorized simulated request is required.');
 readonly currentState=signal<SimulatedPbcState|null>(null);readonly pending=signal<ReviewPending|null>(null);
 readonly proof=signal<SimulationPreview|null>(null);readonly bytesReviewed=signal(false);readonly assent=new FormControl(false,{nonNullable:true});
 readonly busy=signal(false);readonly failed=signal(false);readonly message=signal('');
 readonly action=allowedAction;
 readonly labels={
  VERIFY:{preview:'Preview independent simulation verification',execute:'Record simulation verification',description:'Record the independent local verification of these exact staged PDF bytes. This does not begin or complete an evidence review.'},
  UNDER_REVIEW:{preview:'Preview starting simulation review',execute:'Record under review',description:'Mark only this exact simulation PDF under review. This is not acceptance.'},
  ACCEPTED:{preview:'Preview accepting exact simulation PDF',execute:'Accept exact simulation PDF',description:'Accept only this exact independently verified simulation PDF and already committed review revision. No real provider evidence or audit file clearance.'},
 };
 private scope:DraftScope|null=null;private destroyed=false;private serial=0;
 constructor(){
  effect(()=>{
   const id=this.requestId(),engagement=this.engagementId(),a=this.session.current(),epoch=this.session.invalidation(),value=this.resource.data();
   untracked(()=>{
    ++this.serial;this.currentState.set(null);this.pending.set(null);this.scope=null;this.resetReview();
    this.busy.set(false);this.failed.set(false);this.message.set('');
    if(!id||!engagement||!a?.staff||!value||epoch!==this.session.invalidation())return;
    try{
      const view=exactScope(value,engagement,id);
      const scope={entity:'native-simulated-pbc-review-'+id,baseRevision:view.contentSha256};
      const prior=this.drafts.readPendingSubmission(scope,pendingDecoder);
      if(prior.state==='ready'){
       if(prior.draft.value.pbcRequestId!==id||prior.draft.value.engagementId!==engagement)throw new Error('Wrong scoped request');
       this.pending.set(prior.draft.value);
      }else if(prior.state==='unavailable'||prior.state==='stale')throw new Error('Pending review checkpoint unavailable');
      this.scope=scope;this.currentState.set(view);
    }catch{this.failed.set(true);this.message.set('Current scope or recovery checkpoint could not be verified. No PDF or decision is available.');}
   });
  });
  inject(DestroyRef).onDestroy(()=>{this.destroyed=true;});
 }
 resetReview(){this.proof.set(null);this.bytesReviewed.set(false);this.assent.setValue(false);}
 private current(serial:number,epoch:number,u:SimulatedPbcState):boolean{
  return !this.destroyed&&serial===this.serial&&epoch===this.session.invalidation()&&
   this.session.current()?.staff===true&&this.currentState()===u&&this.requestId()===u.pbcRequestId&&this.engagementId()===u.engagementId;
 }
 async download(){
  const u=this.currentState(),serial=this.serial,epoch=this.session.invalidation();
  if(!u||!this.current(serial,epoch,u)||!this.action(u)||this.pending()||this.busy()||this.proof())return;
  this.busy.set(true);this.resetReview();this.message.set('');
  try{
   const response=await fetch('/api/pbc/uploads/'+u.uploadId+'/download',{credentials:'same-origin',redirect:'error',cache:'no-store'});
   const bytes=await verifiedSimulatedPbcBytes(response,{uploadIntentId:u.uploadId,sha256:u.contentSha256,byteCount:u.byteCount});
   if(!this.current(serial,epoch,u))return;
   const url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'})),a=document.createElement('a');
   a.href=url;a.download=u.fileName;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
   this.bytesReviewed.set(true);this.failed.set(false);
  }catch{if(this.current(serial,epoch,u)){this.failed.set(true);this.message.set('Exact authorized PDF bytes could not be verified. No file was saved.');}}
  finally{if(this.current(serial,epoch,u))this.busy.set(false);}
 }
 async preview(){
  const u=this.currentState(),serial=this.serial,epoch=this.session.invalidation();
  if(!u||!this.current(serial,epoch,u)||this.pending()||this.busy()||this.proof()||!this.bytesReviewed()||!this.assent.value)return;
  const action=this.action(u);if(!action)return;
  const fields:PreviewFields={action,requestId:crypto.randomUUID(),expectedRevision:u.revision,reviewedUploadIntentId:u.uploadId,
   reviewedUploadRevision:u.uploadRevision,reviewedContentSha256Hex:u.contentSha256};
  this.busy.set(true);this.message.set('');
  try{
   const r=await this.api.command(transfer(u.pbcRequestId)+'/preview',fields);
   if(!this.current(serial,epoch,u))return;
   if(!r.ok)throw new Error('Preview unavailable');
   this.proof.set(readPreview(r.value,u,fields));this.failed.set(false);
  }catch{if(this.current(serial,epoch,u)){this.resetReview();this.failed.set(true);this.message.set('The exact simulation review preview is unavailable. Recheck the current scope and PDF.');}}
  finally{if(this.current(serial,epoch,u))this.busy.set(false);}
 }
 async commit(){
  const u=this.currentState(),p=this.proof(),scope=this.scope,serial=this.serial,epoch=this.session.invalidation(),actor=this.session.current();
  if(!u||!p||!scope||!actor||!this.current(serial,epoch,u)||this.pending()||this.busy()||!this.assent.value||!this.bytesReviewed()||p.action!==this.action(u))return;
  this.busy.set(true);this.message.set('');
  try{
   const fresh=exactScope(await this.api.get(transfer(u.pbcRequestId),pbcSimulationState),u.engagementId,u.pbcRequestId);
   if(!this.current(serial,epoch,u))return;
   if(!sameBasis(u,fresh)){this.currentState.set(fresh);this.resetReview();throw new Error('Changed simulation basis');}
   const checkpoint:ReviewPending={...p.fields,pbcRequestId:u.pbcRequestId,engagementId:u.engagementId,requestHash:p.requestHash,reviewBasis:p.reviewBasis};
   if(!this.drafts.save(scope,checkpoint,pendingDecoder,true))throw new Error('Checkpoint unavailable');
   this.pending.set(checkpoint);this.resetReview();
   const {action,...fields}=p.fields;
   const envelope={...fields,reviewed:true,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash};
   const r=await this.api.command(action==='VERIFY'?transfer(u.pbcRequestId):base(u.pbcRequestId)+'/state',
     action==='VERIFY'?{...envelope,action}:{...envelope,state:action,clarificationReason:null});
   if(!this.current(serial,epoch,u))return;
   if(!r.ok){
    if(!r.unknown&&this.drafts.clear(scope.entity)){this.pending.set(null);this.failed.set(true);this.message.set(r.message);return;}
    throw new Error('Unconfirmed local review');
   }
   if(action==='VERIFY')matchReceipt(readReceipt(r.value),checkpoint,actor.userId,actor.generation);
   else if(r.value!==true)throw new Error('Invalid source acknowledgement');
   await this.confirm(u,checkpoint,serial,epoch,actor.userId,actor.generation);
  }catch{
   if(this.current(serial,epoch,u)||(!this.destroyed&&this.serial===serial&&this.session.invalidation()===epoch)){
    this.failed.set(true);this.message.set(this.pending()?'The result is unconfirmed. Check the recorded simulation decision; do not resend.':'The reviewed scope changed or could not be verified. No new decision was submitted.');
   }
  }finally{if(!this.destroyed&&serial===this.serial&&epoch===this.session.invalidation())this.busy.set(false);}
 }
 async recover(){
  const u=this.currentState(),p=this.pending(),actor=this.session.current(),serial=this.serial,epoch=this.session.invalidation();
  if(!u||!p||!actor||!this.current(serial,epoch,u)||this.busy())return;
  this.busy.set(true);
  try{await this.confirm(u,p,serial,epoch,actor.userId,actor.generation);}
  catch{if(this.current(serial,epoch,u)){this.failed.set(true);this.message.set('No matching current decision was verified. Do not resend.');}}
  finally{if(!this.destroyed&&serial===this.serial&&epoch===this.session.invalidation())this.busy.set(false);}
 }
 private async confirm(u:SimulatedPbcState,p:ReviewPending,serial:number,epoch:number,actorId:string,actorEpoch:string){
  const out=await this.api.get(transfer(u.pbcRequestId)+'/receipts/'+p.requestId+'?requestHash='+encodeURIComponent(p.requestHash),readLookup);
  if(!this.current(serial,epoch,u))return;
  if(!out.found||!out.receipt)throw new Error('Private receipt not found');
  const r=matchReceipt(out.receipt,p,actorId,actorEpoch);
  const state=exactScope(await this.api.get(transfer(u.pbcRequestId),pbcSimulationState),u.engagementId,u.pbcRequestId);
  if(!this.current(serial,epoch,u))return;
  if(state.state!==r.state||state.revision!==r.revision||state.uploadId!==p.reviewedUploadIntentId||
    state.uploadRevision!==r.uploadRevision||state.contentSha256!==p.reviewedContentSha256Hex||!state.verification||
    state.verification.verificationId!==r.verification.verificationId||state.verification.operationId!==r.verification.operationId||
    state.verification.objectId!==r.verification.objectId||
    !this.scope||!this.drafts.clear(this.scope.entity))throw new Error('Current scope is not the recorded transition');
  this.pending.set(null);this.currentState.set(state);this.failed.set(false);
  this.message.set('Exact simulation decision verified: '+state.state+'.');
 }
}
