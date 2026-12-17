import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { form,FormField,maxLength,required } from '@angular/forms/signals';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,obj,sha256 } from '../../core/decode';
import { PbcSummaryDelegation } from './pbc-summary-delegation';
import { LocalPbcPdfUpload } from './local-pbc-pdf-upload';
import { assertDistinct,optionalPortalPbcReplyReceipt,portalPbcDetail,portalPbcHistory,portalPbcPreview,portalPbcReplyReceipt } from '../engagements/portal-text-pbc-contracts';

const reference=obj({requestId:guid,bodySha256:sha256});
type Reference=ReturnType<typeof reference>;
type Proof=ReturnType<typeof portalPbcPreview>;
type Receipt=ReturnType<typeof portalPbcReplyReceipt>;
const hash=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),
  n=>n.toString(16).padStart(2,'0')).join('');
@Component({
  imports:[RouterLink,FormField,MatButtonModule,LocalPbcPdfUpload,PbcSummaryDelegation,...SHARED],
  template:`
    <a routerLink="/portal">Back to client portal</a>
    <audit-page-header title="Client portal text request" description="Reply only in the portal. Any allowed local staging is separate from acceptance and provider delivery. Any supported summary delegation is separate and does not share this request or thread." />
    <button matButton type="button" (click)="detail.reload()" [disabled]="busy()">Refresh exact text request</button>
    <audit-state [loading]="detail.loading()" [error]="detail.error()" label="text request assigned to your active portal membership" />
    @if(detail.data();as d){
      <section class="panel" aria-label="Exact request assigned to your portal membership">
        <h2>{{d.objective}}</h2><p>{{d.area}} · requested date {{d.dueDate}}</p>
        @if(d.instructions&&d.instructions!==d.objective){<p>{{d.instructions}}</p>}
        <p>Visible in your portal only. {{d.nativeLocalPbcPdfAvailable?'Local PDF staging is available below.':'Attachments are unavailable for this request.'}}</p>
      </section>
      @if(d.delegation;as owner){
        <audit-pbc-summary-delegation [requestId]="d.id" [owner]="owner" (refreshRequested)="detail.reload()" />
      }
      <section class="panel" aria-label="Current request conversation">
        <h2>Text conversation</h2>
        <audit-state [loading]="history.loading()" [error]="history.error()" label="retained text messages" />
        @if(history.data();as h){
          @for(m of h.conversation;track m.id){
            <article><h3>{{m.speaker==='staff'?'Audit team':'Client'}}</h3><time [dateTime]="m.at">{{m.at}}</time><p>{{m.body}}</p></article>
          }@empty{<p>No retained text replies on this page.</p>}
          <nav aria-label="Text conversation pages">
            <button matButton type="button" [disabled]="h.conversationPage===0||history.loading()||busy()" (click)="page.set(h.conversationPage-1)">Previous messages</button>
            <span aria-live="polite">Page {{h.conversationPage+1}}</span>
            <button matButton type="button" [disabled]="!h.hasMoreConversation||h.conversationPage>=10000||history.loading()||busy()" (click)="page.set(h.conversationPage+1)">Next messages</button>
          </nav>
        }
      </section>
      @if(d.canReply&&!pending()){
        <section class="panel" aria-label="Prepare a portal reply">
          <h2>Reply in the portal</h2>
          <form (submit)="$event.preventDefault();prepare()">
            <fieldset [disabled]="busy()"><label>Reply text<textarea aria-label="Reply text" rows="3" [formField]="fields.body"></textarea></label></fieldset>
            <button matButton type="submit" [disabled]="busy()||!ready()||!fields().valid()">Preview your portal reply</button>
          </form>
        </section>
      }
    }
    <audit-local-pbc-pdf-upload [requestId]="id()" [context]="detail.data()" (refreshRequested)="detail.reload()" />
    @if(proof();as p){
      <section class="panel" aria-label="Reviewed exact portal reply">
        <h2>Review your exact portal reply</h2><p>{{p.fields.body}}</p>
        <p>Request <code>{{id()}}</code> · conversation revision {{p.fields.expectedConversationRevision}}. This does not send email or approve evidence.</p>
        <label><input type="checkbox" #assent [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(assent.checked)" />
          I reviewed this exact text and request.</label>
        <button matButton type="button" (click)="submit()" [disabled]="busy()||!reviewed()">Record reviewed portal reply</button>
      </section>
    }
    @if(pending()){
      <p role="status">A reply may already have been recorded. Check the original receipt before doing anything else.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Check retained portal reply receipt</button>
    }
    @if(receipt();as r){<p>Verified your retained portal reply <code>{{r.communicationId}}</code>.</p>}
    <p aria-live="polite">{{notice()}}</p>`,
})
export class ClientPortalTextPbc {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  readonly id=routeGuid();
  private readonly base=computed(()=>'/api/ui/portal/requests/'+this.id());
  private readonly scope=computed(()=>{
    const s=this.session.current();
    return this.id()&&s?.staff===false&&s.nativePortalAccount?JSON.stringify([s.firmId,s.userId,s.generation,this.session.invalidation(),this.id()]):null;
  });
  readonly detail=this.api.resource(()=>this.scope()?this.base():null,(raw,path)=>{
    const d=portalPbcDetail(raw,path);
    if(d.id!==this.id())throw new Error('Wrong portal request');
    return d;
  });
  readonly page=signal(0);
  readonly history=this.api.resource(()=>this.detail.data()?.id===this.id()&&this.scope()
    ?this.base()+'/history?uploadPage=0&conversationPage='+this.page()+'&pageSize=25':null,(raw,path)=>{
    const h=portalPbcHistory(raw,path);
    if(h.requestId!==this.id()||h.uploadPage!==0||h.conversationPage!==this.page()||h.pageSize!==25||
       (h.hasMoreConversation&&h.conversation.length!==25))throw new Error('Wrong portal history page');
    assertDistinct(h.conversation.map(m=>m.id),'message identities');return h;
  });
  readonly model=signal({body:''});
  readonly fields=form(this.model,p=>{required(p.body);maxLength(p.body,4000);});
  readonly pending=signal<Reference|null>(null);
  readonly proof=signal<Proof|null>(null);
  readonly ready=signal(false);
  readonly busy=signal(false);
  readonly reviewed=signal(false);
  readonly receipt=signal<Receipt|null>(null);
  readonly notice=signal('');
  private storage:string|null=null;
  constructor(){
    effect(()=>{
      const scope=this.scope();
      untracked(()=>{
        this.storage=null;this.ready.set(false);this.busy.set(false);this.pending.set(null);this.receipt.set(null);
        this.model.set({body:''});this.page.set(0);this.notice.set('');
        if(scope)void this.restore(scope);
      });
    });
    effect(()=>{this.scope();this.model();this.detail.data();untracked(()=>{this.proof.set(null);this.reviewed.set(false);});});
  }
  private async restore(scope:string){
    try{
      const key='native-portal-text-reply:'+await hash(scope);
      if(this.scope()!==scope)return;
      const encoded=sessionStorage.getItem(key);
      if(encoded){
        if(encoded.length>250)throw new Error();
        this.pending.set(reference(JSON.parse(encoded),'recovery reference'));
      }
      this.storage=key;this.ready.set(true);
    }catch{if(this.scope()===scope)this.notice.set('Pending-request storage unavailable. Nothing was sent.');}
  }
  async prepare(){
    const d=this.detail.data(),scope=this.scope(),model=this.model(),body=model.body.trim();
    if(!d?.canReply||!scope||!body||!this.fields().valid()||this.busy()||this.pending()||!this.ready())return;
    this.proof.set(null);this.reviewed.set(false);this.busy.set(true);this.notice.set('');
    const requestId=crypto.randomUUID(),revision=d.conversationRevision;
    try{
      const r=await this.api.command(this.base()+'/reply/preview',{requestId,body,expectedConversationRevision:revision,reviewed:false});
      if(this.scope()!==scope||this.model()!==model||this.detail.data()!==d)return;
      if(!r.ok){this.notice.set(r.message);return;}
      const p=portalPbcPreview(r.value,'exact reply preview');
      if(p.requestId!==requestId||p.blockers.length||p.fields.body!==body||p.fields.expectedConversationRevision!==revision)throw new Error();
      this.proof.set(p);
    }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact reviewed reply.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  private accept(receipt:Receipt,pending:Reference){
    if(receipt.requestId!==pending.requestId||receipt.pbcRequestId!==this.id()||receipt.bodySha256!==pending.bodySha256||!this.storage)throw new Error();
    sessionStorage.removeItem(this.storage);
    this.pending.set(null);this.receipt.set(receipt);this.notice.set('Verified your retained portal reply.');
    this.model.set({body:''});this.page.set(0);this.detail.reload();
  }
  async submit(){
    const p=this.proof(),d=this.detail.data(),scope=this.scope(),storage=this.storage;
    if(!p||!d?.canReply||!scope||!storage||!this.reviewed()||this.busy()||this.pending()||
       p.fields.expectedConversationRevision!==d.conversationRevision)return;
    this.busy.set(true);this.reviewed.set(false);this.proof.set(null);
    try{
      const pending={requestId:p.requestId,bodySha256:await hash(p.fields.body)};
      if(this.scope()!==scope)return;
      sessionStorage.setItem(storage,JSON.stringify(pending));this.pending.set(pending);
      const r=await this.api.command(this.base()+'/reply',{...p.fields,requestId:p.requestId,reviewBasis:p.reviewBasis,
        expectedRequestHash:p.requestHash,reviewed:true});
      if(this.scope()!==scope)return;
      if(!r.ok){this.notice.set(r.message+' Look up the original receipt without resending.');return;}
      this.accept(portalPbcReplyReceipt(r.value,'retained portal reply'),pending);
    }catch{if(this.scope()===scope)this.notice.set(this.pending()?'Reply outcome unconfirmed. Check the original receipt.':'Could not save a recoverable request reference. Nothing was sent.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  async recover(){
    const pending=this.pending(),scope=this.scope();
    if(!pending||!scope||this.busy())return;
    this.busy.set(true);
    try{
      const receipt=await this.api.get(this.base()+'/reply-receipts/'+pending.requestId,optionalPortalPbcReplyReceipt);
      if(this.scope()!==scope)return;
      if(!receipt){this.notice.set('No matching receipt verified. Do not resend the original request.');return;}
      this.accept(receipt,pending);
    }catch{if(this.scope()===scope)this.notice.set('Could not verify an actor-owned reply receipt. Do not resend.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
}
