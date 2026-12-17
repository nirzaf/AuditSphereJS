import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { form, FormField, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { TabDrafts,pendingRequestReference,type PendingRequestReference } from '../../core/tab-drafts';
import { decodeSupplementalReviewPoints,decodeSupplementalRaisePreview,decodeSupplementalRaiseReceipt,
  decodeSupplementalRaiseLookup } from './native-supplemental-review-point-contracts';
type Preview=ReturnType<typeof decodeSupplementalRaisePreview>;
type Receipt=ReturnType<typeof decodeSupplementalRaiseReceipt>;

@Component({
  imports:[RouterLink,FormField,MatButtonModule,...SHARED],
  template:`<a [routerLink]="['/app/engagements',engagementId(),'audit-plan']">Back to Audit Plan</a>
    <audit-page-header title="Supplemental workpaper review points" description="Administrative points on one independently reviewed retained workpaper. These are not anchored review notes, file approval, or an audit conclusion." />
    <button matButton type="button" (click)="points.reload()" [disabled]="busy()">Refresh workpaper review points</button>
    <audit-state [loading]="points.loading()" [error]="points.error()" label="exact supplemental workpaper review points" />
    @if(points.data();as data) {
      <section class="panel" aria-label="Retained workpaper review points">
        <h2>Retained workpaper <code>{{data.workpaperId}}</code> · revision {{data.targetRevision}}</h2>
        @for(p of data.items;track p.reviewPointId){
          <article><h3><a [routerLink]="['/app/engagements',engagementId(),'fieldwork','supplemental-workpapers',data.workpaperId,'review-points',p.reviewPointId]">Open administrative review point <code>{{p.reviewPointId}}</code></a></h3>
            <p>{{p.comment}}</p>
            <p>{{p.cleared?'Cleared':p.significant?'Open, marked significant':'Open'}} · disposition revision {{p.dispositionRevision}}</p>
          </article>
        } @empty { <p>No retained administrative points on this exact revision.</p> }
      </section>
      @if (data.canRaise&&!pending()) {
        <section class="panel" aria-label="Raise one administrative review point">
          <h2>Raise an administrative review point</h2>
          <form (submit)="$event.preventDefault();prepare()">
            <fieldset [disabled]="busy()">
              <label>Review point comment<textarea aria-label="Review point comment" rows="3" [formField]="fields.comment"></textarea></label>
              <label><input type="checkbox" [formField]="fields.significant" /> Mark this administrative point significant</label>
            </fieldset>
            <button matButton type="submit" [disabled]="busy()||!fields().valid()">Preview new review point</button>
          </form>
        </section>
      }
    }
    @if(proof();as p){
      <section class="panel" aria-label="Reviewed exact point creation">
        <h2>Review new administrative point</h2><p>Workpaper {{p.workpaperId}} · revision {{p.targetRevision}}</p>
        <p>{{p.fields.comment}} · {{p.fields.significant?'Significant':'Not marked significant'}}</p>
        <label><input type="checkbox" #assent [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(assent.checked)" />
          I reviewed this exact workpaper, revision and administrative comment.</label>
        <button matButton type="button" [disabled]="busy()||!reviewed()" (click)="execute()">Raise reviewed point</button>
      </section>
    }
    @if(pending()){
      <p role="status">The original request may already be retained. Look up the exact receipt without sending another command.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Look up exact creation receipt</button>
    }
    @if(receipt();as r){<p>Verified retained administrative review point <code>{{r.reviewPoint.reviewPointId}}</code>.</p>}
    <p aria-live="polite">{{message()}}</p>`,
})
export class NativeSupplementalReviewPoints {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  private readonly drafts=inject(TabDrafts);
  readonly id=routeGuid();
  readonly engagementId=routeGuid('engagementId');
  private readonly base=computed(()=>'/api/ui/audit/native-supplemental-workpapers/'+this.id()+'/review-points');
  private readonly scope=computed(()=>{
    const s=this.session.current();
    return this.id()&&this.engagementId()&&s?.staff?JSON.stringify([s.userId,s.firmId,s.generation,this.session.invalidation(),this.engagementId(),this.id()]):null;
  });
  readonly points=this.api.resource(()=>this.scope()?this.base():null,(raw,path)=>{
    const points=decodeSupplementalReviewPoints(raw,path);
    if(points.workpaperId!==this.id()||points.engagementId!==this.engagementId()||points.items.some(i=>i.engagementId!==this.engagementId()))throw new Error('Wrong workpaper context');
    return points;
  });
  readonly model=signal({significant:false,comment:''});
  readonly fields=form(this.model,p=>{required(p.comment);maxLength(p.comment,4000);});
  readonly proof=signal<Preview|null>(null);
  readonly reviewed=signal(false);
  readonly busy=signal(false);
  readonly pending=signal<PendingRequestReference|null>(null);
  readonly receipt=signal<Receipt|null>(null);
  readonly message=signal('');
  private intent:Preview|null=null;
  private readonly checkpointReady=signal(false);
  private checkpoint(baseRevision:string){return {entity:'native-supplemental-review-point-create/'+this.engagementId()+'/'+this.id(),baseRevision};}
  constructor(){
    effect(()=>{
      const scope=this.scope();
      untracked(()=>{
        this.proof.set(null);this.reviewed.set(false);this.receipt.set(null);this.model.set({comment:'',significant:false});
        this.pending.set(null);this.intent=null;this.busy.set(false);this.message.set('');
        this.checkpointReady.set(false);
        if(scope)void this.restore(scope);
      });
    });
    effect(()=>{this.model();this.points.data();untracked(()=>{this.proof.set(null);this.reviewed.set(false);});});
  }
  private async restore(scope:string){
    try {
      const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('review-point-checkpoint-v1:'+scope));
      const fingerprint=Array.from(new Uint8Array(buffer),x=>x.toString(16).padStart(2,'0')).join('');
      if(this.scope()!==scope)return;
      const prior=this.drafts.readPendingRequest(this.checkpoint(fingerprint));
      if(prior.state==='ready')this.pending.set(prior.draft.value);
      if(prior.state==='unavailable'){this.message.set('Pending-request storage is unavailable. Nothing was sent.');return;}
      this.checkpointReady.set(true);
    }catch{if(this.scope()===scope)this.message.set('Pending-request storage could not be checked. Nothing was sent.');}
  }
  private matches(r:Receipt,p:PendingRequestReference){
    const point=r.reviewPoint,intent=this.intent;
    return r.requestId===p.requestId&&r.requestHash===p.requestHash&&point.targetId===this.id()&&point.engagementId===this.engagementId()&&
      point.raisedByUserId===this.session.current()?.userId&&point.dispositionRevision==='1'&&!point.cleared&&
      (!intent||(point.significant===intent.fields.significant&&point.comment===intent.fields.comment));
  }
  async prepare(){
    const data=this.points.data(),scope=this.scope(),model=this.model();
    const fields={significant:model.significant,comment:model.comment.trim()};
    if(!data?.canRaise||!scope||!this.checkpointReady()||!fields.comment||!this.fields().valid()||this.pending()||this.busy())return;
    this.proof.set(null);this.reviewed.set(false);this.busy.set(true);this.message.set('');
    const requestId=crypto.randomUUID();
    try {
      const result=await this.api.command(this.base()+'/preview',{requestId,expectedTargetRevision:data.targetRevision,fields,reviewed:false});
      if(this.scope()!==scope||this.model()!==model||this.points.data()!==data)return;
      if(!result.ok){this.message.set(result.message);return;}
      const proof=decodeSupplementalRaisePreview(result.value,'creation preview');
      if(proof.requestId!==requestId||proof.workpaperId!==data.workpaperId||proof.engagementId!==data.engagementId||proof.targetRevision!==data.targetRevision||
        proof.fields.comment!==fields.comment||proof.fields.significant!==fields.significant)throw new Error();
      this.proof.set(proof);
    }catch{if(this.scope()===scope)this.message.set('The exact creation preview could not be verified.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  private finish(r:Receipt){
    if(!this.drafts.clear(this.checkpoint(r.requestHash).entity)){
      this.message.set('The receipt was verified, but its tab checkpoint could not be cleared. Look it up again before proceeding.');return;
    }
    this.pending.set(null);this.intent=null;this.receipt.set(r);this.model.set({significant:false,comment:''});
    this.message.set('Verified the original creation request.');this.points.reload();
  }
  async execute(){
    const p=this.proof(),scope=this.scope();
    if(!p||!scope||!this.reviewed()||this.pending()||this.busy()||!this.points.data()?.canRaise)return;
    const checkpoint={requestId:p.requestId,requestHash:p.requestHash};
    if(!this.drafts.save(this.checkpoint(p.reviewBasis),checkpoint,pendingRequestReference,true)){
      this.message.set('A recoverable request reference could not be saved. Nothing was sent.');return;
    }
    this.pending.set(checkpoint);this.intent=p;this.proof.set(null);this.reviewed.set(false);this.busy.set(true);
    try{
      const result=await this.api.command(this.base(),{requestId:p.requestId,expectedTargetRevision:p.targetRevision,fields:p.fields,
        reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true});
      if(this.scope()!==scope)return;
      if(!result.ok){this.message.set(result.message+' Look up the original request without resending.');return;}
      const receipt=decodeSupplementalRaiseReceipt(result.value,'creation receipt');
      if(!this.matches(receipt,checkpoint))throw new Error();
      this.finish(receipt);
    }catch{if(this.scope()===scope)this.message.set('Creation outcome unconfirmed. Look up the original request.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  async recover(){
    const pending=this.pending(),scope=this.scope();
    if(!pending||!scope||this.busy())return;
    this.busy.set(true);
    try{
      const result=await this.api.get(this.base()+'/receipts/'+pending.requestId+'?requestHash='+pending.requestHash,decodeSupplementalRaiseLookup);
      if(this.scope()!==scope)return;
      if(!result.found||!result.receipt||!this.matches(result.receipt,pending)){
        this.message.set('No matching actor-owned receipt verified. Do not resend the original request.');return;
      }
      this.finish(result.receipt);
    }catch{if(this.scope()===scope)this.message.set('Receipt unavailable. Do not resend.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
}
