import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,nullable,obj,oneOf,sha256 } from '../../core/decode';
import { bytesDigest,checkedDraftBytes,decodeSharedManagementDrafts,draftText,saveDraft,type PortalManagementDraft } from './native-management-letter-contracts';
const root='/api/ui/portal/documents';
const reference=obj({kind:oneOf('COMMENT','ACK'),reviewId:guid,deliverableId:guid,sha256,bodyHash:nullable(sha256),requestId:nullable(guid)});
type Pending=ReturnType<typeof reference>;
const bodyHash=(value:string)=>bytesDigest(new TextEncoder().encode(value).buffer);

@Component({
 imports:[RouterLink,MatButtonModule,...SHARED],
 template:`
 <a routerLink="/portal">Back to client portal</a>
 <audit-page-header title="Unsigned management letter drafts" description="Only exact drafts deliberately shared with your current portal membership appear here. Acknowledging a draft is not signing or approving an audit deliverable and is not evidence of email delivery." />
 <button matButton type="button" [disabled]="busy()" (click)="refresh()">Refresh shared unsigned drafts</button>
 <audit-state [loading]="view.loading()" [error]="view.error()" label="unsigned drafts in your exact portal scope" />
 @if(view.data();as ws){
   @for(d of ws.documents;track d.reviewId){
     <section class="panel" [attr.data-review-id]="d.reviewId" [attr.aria-label]="d.title">
       <h2>{{d.title}}</h2>
       <p>Unsigned draft · version {{d.version}} · {{d.context.clientName}} · {{d.context.periodStart}} to {{d.context.periodEnd}}.</p>
       <p>DOCX SHA-256 <code>{{d.sha256}}</code></p>
       <button matButton type="button" (click)="download(d)" [disabled]="busy()||!!pending()">Download exact unsigned draft</button>
       <ul aria-label="Draft comments">
          @for(c of d.comments;track c.commentId){
           <li [attr.data-comment-id]="c.commentId"><p>{{c.body}}</p>@if(c.resolution){<p>Recorded resolution: {{c.resolution}}</p>}</li>
          }@empty{<li>No retained comments on this draft.</li>}
       </ul>
       @if(d.acknowledgedAt){
         <p>Acknowledged this exact unsigned draft at <time [dateTime]="d.acknowledgedAt">{{d.acknowledgedAt}}</time>.</p>
       }@else if(!pending()){
         @if(editing()===d.reviewId){
           <label>Draft comment<textarea #reply maxlength="4000" aria-label="Draft comment" [disabled]="busy()" [value]="comment()" (input)="comment.set(reply.value)"></textarea></label>
           <button matButton type="button" [disabled]="busy()||!ready()||!comment().trim()" (click)="postComment(d)">Record comment in the portal</button>
         }@else{<button matButton type="button" [disabled]="busy()||!ready()" (click)="chooseComment(d)">Prepare a comment on this draft</button>}
         @if(hasVerified(d)){
           @if(hasOpenComments(d)){
             <p>All comments must be resolved before you acknowledge this version.</p>
           }@else{
             <label><input #review type="checkbox" [checked]="assent()===d.reviewId" (change)="reviewVersion(d,review.checked)" />
               I reviewed this exact unsigned draft and checksum.</label>
             <button matButton type="button" [disabled]="busy()||!ready()||assent()!==d.reviewId" (click)="acknowledge(d)">Acknowledge this exact unsigned draft</button>
           }
         }@else{<p>Verify the exact DOCX bytes before acknowledging this draft.</p>}
       }
     </section>
   }@empty{<p>No scoped unsigned management letter drafts are visible in your current membership. Other document types are not shown here.</p>}
 }
 @if(pending()){
   <button matButton type="button" [disabled]="busy()" (click)="recover()">Check original portal action</button>
 }
 <p role="status">{{notice()}}</p>
 `,
})
export class NativePortalManagementDrafts {
 private readonly api=inject(Api);private readonly session=inject(SessionService);
 private readonly scope=computed(()=>{
  const a=this.session.current();return a?.staff===false&&a.nativePortalAccount?JSON.stringify([a.userId,a.firmId,a.generation,this.session.invalidation()]):null;
 });
 readonly view=this.api.resource(()=>this.scope()?root:null,decodeSharedManagementDrafts);
 readonly editing=signal<string|null>(null);readonly comment=signal('');readonly assent=signal<string|null>(null);
 readonly ready=signal(false);readonly busy=signal(false);readonly notice=signal('');
 readonly pending=signal<Pending|null>(null);
 private readonly verified=signal<{id:string;sha:string}|null>(null);
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.key=null;this.pending.set(null);this.notice.set('');this.ready.set(false);this.busy.set(false);
   this.verified.set(null);this.editing.set(null);this.comment.set('');this.assent.set(null);if(s)void this.restore(s);
  });});
  effect(()=>{this.view.data();untracked(()=>this.assent.set(null));});
 }
 refresh(){this.verified.set(null);this.assent.set(null);this.view.reload();}
 private async restore(s:string){
  try{
   const key='unsigned-management-portal:'+await bodyHash(s);
   if(this.scope()!==s)return;
   const v=sessionStorage.getItem(key);
   if(v){if(v.length>700)throw new Error();const ref=reference(JSON.parse(v),'retained exact portal action');
     if((ref.kind==='COMMENT')!==(ref.requestId!==null)||((ref.kind==='COMMENT')!==(ref.bodyHash!==null)))throw new Error();this.pending.set(ref);}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Recovery storage is unavailable. Nothing was submitted.');}
 }
 private current(d:PortalManagementDraft){return this.view.data()?.documents.includes(d)===true;}
 hasOpenComments(d:PortalManagementDraft){return d.comments.some(c=>!c.resolution);}
 hasVerified(d:PortalManagementDraft){const f=this.verified();return f?.id===d.reviewId&&f.sha===d.sha256;}
 reviewVersion(d:PortalManagementDraft,assent:boolean){this.assent.set(assent&&this.current(d)&&this.hasVerified(d)&&!this.hasOpenComments(d)?d.reviewId:null);}
 chooseComment(d:PortalManagementDraft){
  if(!this.current(d)||d.acknowledgedAt||this.busy()||this.pending())return;
  this.editing.set(d.reviewId);this.comment.set('');this.assent.set(null);
 }
 async download(d:PortalManagementDraft){
  const s=this.scope();if(!s||!this.current(d)||this.pending()||this.busy())return;
  this.busy.set(true);this.notice.set('');this.assent.set(null);this.verified.set(null);
  try{
    const blob=await checkedDraftBytes(d.downloadPath,d);
    if(this.scope()!==s||!this.current(d))return;
    saveDraft(blob,d.fileName);this.verified.set({id:d.reviewId,sha:d.sha256});
    this.notice.set('Verified the exact unsigned DOCX checksum. Review the downloaded file before acknowledging.');
  }catch{if(this.scope()===s)this.notice.set('The exact DOCX could not be verified. No file was saved.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 private store(ref:Pending){if(!this.key)throw new Error();sessionStorage.setItem(this.key,JSON.stringify(ref));this.pending.set(ref);}
 private async reconcile(ref:Pending,s:string,ack?:string){
  const c=ref.kind==='COMMENT'?await this.api.get(root+'/'+ref.reviewId+'/comment-receipts/'+ref.requestId,nullable(guid)):null;
  if(this.scope()!==s)return;
  if(ref.kind==='COMMENT'&&(!c||ack&&c!==ack))throw new Error();
  const data=await this.api.get(root,decodeSharedManagementDrafts);
  if(this.scope()!==s)return;
  const doc=data.documents.find(x=>x.reviewId===ref.reviewId&&x.deliverableId===ref.deliverableId&&x.sha256===ref.sha256);
  if(!doc||!this.key)throw new Error();
  if(ref.kind==='COMMENT'){
   const thread=doc.comments.find(x=>x.commentId===c&&x.fromClient);
   if(!thread||thread.bodySha256!==ref.bodyHash||await bodyHash(thread.body)!==ref.bodyHash)throw new Error();
  }else if(!doc.acknowledgedAt||this.hasOpenComments(doc))throw new Error();
  if(this.scope()!==s)return;
  sessionStorage.removeItem(this.key);this.pending.set(null);this.assent.set(null);this.editing.set(null);this.comment.set('');
  this.notice.set(ref.kind==='COMMENT'?'Verified your original retained comment.':'Verified acknowledgment of this exact unsigned draft.');
  this.view.reload();
 }
 async postComment(doc:PortalManagementDraft){
  const s=this.scope();if(!s||!this.current(doc)||doc.acknowledgedAt||this.editing()!==doc.reviewId||!this.ready()||this.busy()||this.pending())return;
  let body:string;
  try{body=draftText(4000)(this.comment().trim(),'draft comment');}catch{return;}
  this.busy.set(true);this.assent.set(null);
  try{
    const ref:Pending={kind:'COMMENT',reviewId:doc.reviewId,deliverableId:doc.deliverableId,sha256:doc.sha256,requestId:crypto.randomUUID(),bodyHash:await bodyHash(body)};
    if(this.scope()!==s||!this.current(doc))return;
    this.store(ref);
    const r=await this.api.command(root+'/'+doc.reviewId+'/comment',{requestId:ref.requestId,body});
    if(this.scope()!==s)return;
    if(!r.ok)throw new Error();
    await this.reconcile(ref,s,guid(r.value,'original portal comment acknowledgement'));
  }catch{if(this.scope()===s)this.notice.set(this.pending()?'Outcome unconfirmed. Check the original portal action without resending.':'Could not retain a receipt reference. Nothing was submitted.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async acknowledge(doc:PortalManagementDraft){
  const s=this.scope();if(!s||!this.current(doc)||!this.hasVerified(doc)||doc.acknowledgedAt||this.hasOpenComments(doc)||
     this.assent()!==doc.reviewId||!this.ready()||this.busy()||this.pending())return;
  this.busy.set(true);this.assent.set(null);
  try{
    const ref:Pending={kind:'ACK',reviewId:doc.reviewId,deliverableId:doc.deliverableId,sha256:doc.sha256,requestId:null,bodyHash:null};
    this.store(ref);
    const r=await this.api.command(root+'/'+doc.reviewId+'/acknowledge',{sha256:doc.sha256,reviewed:true});
    if(this.scope()!==s)return;
    if(!r.ok||r.value!==true)throw new Error();
    await this.reconcile(ref,s);
  }catch{if(this.scope()===s)this.notice.set(this.pending()?'Outcome unconfirmed. Check the original portal action without resending.':'Could not retain an acknowledgment reference. Nothing was submitted.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async recover(){
  const ref=this.pending(),s=this.scope();if(!ref||!s||this.busy())return;
  this.busy.set(true);
  try{await this.reconcile(ref,s);}
  catch{if(this.scope()===s)this.notice.set('No exact original portal outcome could be verified. Do not resend.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
