import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,nullable,obj,sha256 } from '../../core/decode';
import { bytesDigest,checkedDraftBytes,decodeStaffManagementDrafts,draftPreviewDetails,draftReceiptLookup,draftText,
 resolvePreviewDetails,saveDraft,sharePreviewDetails,staffDraftAction,staffDraftBasePreview,withdrawPreviewDetails,
 type DraftAction,type StaffManagementDraft,type finding } from '../portal/native-management-letter-contracts';
type Fields=Record<string,string>;
type Proof={action:DraftAction;requestId:string;requestHash:string;reviewBasis:string;draft:{deliverableId:string;sha256:string};audience:string|null;
 client:string|null;commentBody:string|null;findings:ReturnType<typeof finding>[];message:string|null;fields:Fields;reviewId:string|null;commentId:string|null;recipientId:string|null};
const checkpoint=obj({action:staffDraftAction,requestId:guid,requestHash:sha256,reviewBasis:sha256,deliverableId:guid,sha256,
 reviewId:nullable(guid),commentId:nullable(guid),recipientId:nullable(guid)});
type Pending=ReturnType<typeof checkpoint>;
const digest=(s:string)=>bytesDigest(new TextEncoder().encode(s).buffer);
@Component({
 imports:[MatButtonModule,...SHARED],
 template:`
 <audit-page-header title="Unsigned management letter drafts" description="Local unsigned drafts only, built from current designated findings. Sharing makes the exact draft visible in the portal to one named member. It does not sign, issue or release a deliverable, clear any control, or send email." />
 <button matButton type="button" [disabled]="busy()" (click)="view.reload()">Refresh unsigned drafts</button>
 <audit-state [loading]="view.loading()" [error]="view.error()" label="scoped unsigned management letter drafts" />
 @if(view.data();as w){
   @if(w.canPrepare&&!pending()){
     <button matButton type="button" (click)="prepareDraft()" [disabled]="busy()||!ready()">Preview exact unsigned management letter</button>
   }
   @for(d of w.drafts;track d.deliverableId){
     <section class="panel" [attr.data-deliverable-id]="d.deliverableId" [attr.aria-label]="d.title">
       <h2>{{d.title}}</h2><p>Unsigned draft · version {{d.version}} · SHA-256 <code>{{d.sha256}}</code>.</p>
       @if(d.downloadPath){
         <button matButton type="button" (click)="download(d)" [disabled]="busy()||!!pending()">Verify and download unsigned draft</button>
       }
       @if(d.status==='WITHDRAWN'){<p>Portal access has been withdrawn.</p>}
       @if(d.share;as share){
         <p>Sharing for this exact draft was recorded for {{share.recipientLabel||'one exact named member'}} only. {{d.current?'Current access is checked separately.':'This draft is no longer current.'}} No email sent.</p>
         @if(share.acknowledgedAt){<p>The named member acknowledged this exact unsigned version.</p>}
         @if(share.canWithdraw&&!pending()){
           @if(editing()===d.deliverableId){
             <label>Withdrawal reason<textarea #note aria-label="Withdrawal reason" maxlength="4000" [value]="narrative()" [disabled]="busy()" (input)="narrative.set(note.value);reset()"></textarea></label>
             <button matButton type="button" (click)="prepareWithdrawal(d)" [disabled]="busy()||!ready()||!narrative().trim()">Preview exact withdrawal</button>
           }@else{<button matButton type="button" [disabled]="busy()||!ready()" (click)="choose(d.deliverableId)">Prepare withdrawal</button>}
         }
         @for(c of share.comments;track c.commentId){
           <article [attr.data-comment-id]="c.commentId"><p>{{c.body}}</p>
             @if(c.resolution){<p>Recorded resolution: {{c.resolution}}</p>}
             @else if(c.canResolve&&!pending()){
               @if(editing()===c.commentId){
                 <label>Comment resolution<textarea #note aria-label="Comment resolution" maxlength="4000" [value]="narrative()" [disabled]="busy()" (input)="narrative.set(note.value);reset()"></textarea></label>
                 <button matButton type="button" (click)="prepareResolution(d,c.commentId)" [disabled]="busy()||!ready()||!narrative().trim()">Preview exact comment resolution</button>
               }@else{<button matButton type="button" [disabled]="busy()||!ready()" (click)="choose(c.commentId)">Prepare comment resolution</button>}
             }
           </article>
         }
       }@else if(w.canShare&&d.canShare&&!pending()){
          @if(hasVerified(d)){
            <label>Exact portal recipient<select #person aria-label="Exact portal recipient" [disabled]="busy()" [value]="selected()[d.deliverableId]||''" (change)="select(d.deliverableId,person.value)">
              <option value="">Choose one current member</option>
              @for(x of w.recipients;track x.membershipId){<option [value]="x.membershipId">{{x.name}}</option>}
            </select></label>
            <button matButton type="button" (click)="prepareShare(d)" [disabled]="busy()||!ready()||!selected()[d.deliverableId]">Preview share to one named member</button>
          }@else{<p>Verify and review the exact local DOCX before making it visible to a client.</p>}
       }
     </section>
   }@empty{<p>No current scoped unsigned drafts are visible.</p>}
 }
 @if(proof();as p){
   <section class="panel" aria-label="Review exact unsigned management letter action">
     <h2>{{label(p.action)}}</h2>
     @if(p.audience){<p>Exact portal audience: {{p.audience}}.</p>}
     @if(p.client){<p>Exact draft context: {{p.client}}.</p>}
     @if(p.draft){<p>Exact unsigned draft <code>{{p.draft.deliverableId}}</code> · SHA-256 <code>{{p.draft.sha256}}</code>.</p>}
     @for(f of p.findings;track f.findingId){
       <article [attr.data-finding-id]="f.findingId"><h3>{{f.findingType}}</h3><p>{{f.impact}}</p><p>Recommendation: {{f.recommendation}}</p>
         @if(f.managementResponse){<p>Management response: {{f.managementResponse}}</p>}
       </article>
     }
     @if(p.commentBody){<p>Exact client comment: {{p.commentBody}}</p>}
     @if(p.message){<p>{{p.message}}</p>}
     <p>This does not sign or issue an audit report, clear a control, or email the client.</p>
     <label><input #ok type="checkbox" [checked]="reviewed()" (change)="reviewed.set(ok.checked)" /> I reviewed the exact included content, scope and action.</label>
     <button matButton type="button" (click)="execute()" [disabled]="busy()||!reviewed()">{{label(p.action)}}</button>
   </section>
 }
 @if(pending()){
   <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original unsigned draft receipt</button>
 }
 <p role="status">{{notice()}}</p>
 `,
})
export class NativeStaffManagementDrafts {
 private readonly api=inject(Api);private readonly session=inject(SessionService);
 readonly id=routeGuid();
 private readonly root=computed(()=>'/api/ui/engagements/'+this.id());
 private readonly base=computed(()=>this.root()+'/native-management-letter');
 private readonly scope=computed(()=>{
  const a=this.session.current();return this.id()&&a?.staff?JSON.stringify([this.id(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 readonly view=this.api.resource(()=>this.scope()?this.base():null,(v,p)=>{
  const x=decodeStaffManagementDrafts(v,p);if(x.engagementId!==this.id())throw new Error('Wrong draft engagement');return x;
 });
 readonly selected=signal<Record<string,string>>({});readonly editing=signal<string|null>(null);readonly narrative=signal('');
 readonly ready=signal(false);readonly busy=signal(false);readonly reviewed=signal(false);readonly notice=signal('');
 readonly pending=signal<Pending|null>(null);readonly proof=signal<Proof|null>(null);
 private readonly verified=signal<{id:string;sha:string}|null>(null);
 private key:string|null=null;
 constructor(){
  effect(()=>{const s=this.scope();untracked(()=>{this.key=null;this.ready.set(false);this.busy.set(false);this.pending.set(null);this.notice.set('');
   this.selected.set({});this.editing.set(null);this.narrative.set('');this.verified.set(null);this.reset();if(s)void this.restore(s);
  });});
  effect(()=>{this.view.data();untracked(()=>this.reset());});
 }
 label(a:DraftAction){return a==='DRAFT'?'Record reviewed unsigned draft':a==='SHARE'?'Share reviewed unsigned draft in portal':
  a==='WITHDRAW'?'Withdraw exact portal access':'Record exact comment resolution';}
 reset(){this.proof.set(null);this.reviewed.set(false);}
 choose(id:string){this.editing.set(id);this.narrative.set('');this.reset();}
 select(id:string,m:string){this.selected.update(x=>({...x,[id]:m}));this.reset();}
 private async restore(s:string){
  try{
   const key='native-staff-management-draft:'+await digest(s);if(this.scope()!==s)return;
   const raw=sessionStorage.getItem(key);if(raw){if(raw.length>850)throw new Error();this.pending.set(checkpoint(JSON.parse(raw),'unsigned draft action identity'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.scope()===s)this.notice.set('Receipt storage is unavailable. Nothing was submitted.');}
 }
 hasVerified(d:StaffManagementDraft){const v=this.verified();return v?.id===d.deliverableId&&v.sha===d.sha256;}
 async download(d:StaffManagementDraft){
  const s=this.scope();if(!s||!d.downloadPath||!this.view.data()?.drafts.includes(d)||this.pending()||this.busy())return;
  this.busy.set(true);this.notice.set('');this.verified.set(null);this.reset();
  try{
   const blob=await checkedDraftBytes(d.downloadPath,d);
   if(this.scope()!==s||!this.view.data()?.drafts.includes(d))return;
   saveDraft(blob,d.fileName);this.verified.set({id:d.deliverableId,sha:d.sha256});
   this.notice.set('Verified exact unsigned DOCX checksum. Review the downloaded file before sharing.');
  }catch{if(this.scope()===s)this.notice.set('Could not verify exact unsigned draft bytes. No file was saved.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 prepareDraft(){
  if(!this.view.data()?.canPrepare)return;
  void this.prepare('DRAFT',null,{kind:'MANAGEMENT_LETTER'},()=>true);
 }
 prepareShare(d:StaffManagementDraft){
  const w=this.view.data(),membershipId=this.selected()[d.deliverableId];
  if(!w?.canShare||!d.canShare||d.share||!w.drafts.includes(d)||!w.recipients.some(i=>i.membershipId===membershipId)||!this.hasVerified(d))return;
  void this.prepare('SHARE',d,{membershipId},()=>this.selected()[d.deliverableId]===membershipId&&this.hasVerified(d));
 }
 prepareWithdrawal(d:StaffManagementDraft){
  const reason=this.narrative().trim(),reviewId=d.share?.reviewId;
  if(!d.share?.canWithdraw||!reviewId||this.editing()!==d.deliverableId||!reason||reason.length>2000||!this.view.data()?.drafts.includes(d))return;
  void this.prepare('WITHDRAW',d,{reviewId,reason},()=>this.narrative().trim()===reason&&this.editing()===d.deliverableId);
 }
 prepareResolution(d:StaffManagementDraft,commentId:string){
  const resolution=this.narrative().trim();
  if(!d.share?.comments.some(x=>x.commentId===commentId&&x.canResolve&&!x.resolution)||
      this.editing()!==commentId||!resolution||resolution.length>4000||!this.view.data()?.drafts.includes(d))return;
  void this.prepare('RESOLVE',d,{resolution},()=>this.narrative().trim()===resolution&&this.editing()===commentId,commentId);
 }
 private path(a:DraftAction,id:string|null,comment:string|null,preview:boolean){
  if(a==='DRAFT')return preview?this.base()+'/preview':this.root()+'/completion/reports';
  if(a==='RESOLVE')return '/api/ui/deliverable-comments/'+comment+(preview?'/native-resolve/preview':'/resolve');
  return '/api/ui/deliverables/'+id+(a==='SHARE'?preview?'/native-share/preview':'/share':
      preview?'/native-withdraw/preview':'/native-withdraw');
 }
 private async prepare(action:DraftAction,draft:StaffManagementDraft|null,fields:Fields,live:()=>boolean,commentId:string|null=null){
  const scope=this.scope(),w=this.view.data(),requestId=crypto.randomUUID();
  if(!scope||!w||!this.ready()||this.busy()||this.pending())return;
  this.reset();this.notice.set('');this.busy.set(true);
  try{
   const r=await this.api.command(this.path(action,draft?.deliverableId??null,commentId,true),{requestId,...fields});
   if(this.scope()!==scope||this.view.data()!==w||!live())return;
   if(!r.ok)throw new Error();
   const p=staffDraftBasePreview(r.value,'exact unsigned draft action');
   if(p.action!==action||p.engagementId!==this.id()||p.requestId!==requestId||
      draft&&(p.deliverableId!==draft.deliverableId||p.sha256!==draft.sha256))throw new Error();
   let findings:ReturnType<typeof finding>[]=[],audience:string|null=null,client:string|null=null,commentBody:string|null=null,recipientId:string|null=null;
   if(action==='DRAFT'){
    const q=draftPreviewDetails(r.value,'draft provenance');
    if(p.deliverableId!==requestId||q.byteCount<256||q.byteCount>2*1024*1024)throw new Error();
    findings=q.findings;client=q.clientName&&q.periodEnd?q.clientName+' · period end '+q.periodEnd:'engagement '+this.id();
   }else if(action==='SHARE'){
    const q=sharePreviewDetails(r.value,'exact recipient disclosure');
    const selected=w.recipients.find(x=>x.membershipId===fields['membershipId']);
    if(!draft||!selected||q.recipientId!==selected.membershipId||q.recipientLabel!==selected.name||
       q.sourceDigest!==draft.sourceDigest||q.fileName!==draft.fileName||q.byteCount!==draft.byteCount||q.version!==draft.version)throw new Error();
    findings=q.findings;recipientId=q.recipientId;audience=q.recipientLabel;
   }else if(action==='WITHDRAW'){
    const q=withdrawPreviewDetails(r.value,'exact withdrawal');
    if(!draft?.share||q.reviewId!==fields['reviewId']||q.reason!==fields['reason']||(draft.share.membershipId!==null&&q.recipientId!==draft.share.membershipId)||q.version!==draft.version)throw new Error();
    recipientId=q.recipientId;audience=draft.share.recipientLabel;
   }else{
    const q=resolvePreviewDetails(r.value,'exact comment resolution');
    if(q.commentId!==commentId||q.reviewId!==draft?.share?.reviewId||q.resolution!==fields['resolution']||
      draft?.share?.comments.find(c=>c.commentId===commentId)?.body!==q.body||await digest(q.body)!==q.bodySha256)throw new Error();
    if(this.scope()!==scope||this.view.data()!==w||!live())return;
    commentBody=q.body;
   }
   if((action==='DRAFT'||action==='SHARE')&&(findings.length===0||new Set(findings.map(f=>f.findingId)).size!==findings.length))throw new Error();
   this.proof.set({action,requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,draft:{deliverableId:p.deliverableId,sha256:p.sha256},
    audience,client,commentBody,findings,message:fields['resolution']??fields['reason']??null,fields,reviewId:draft?.share?.reviewId??null,commentId,recipientId});
  }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact unsigned draft action. Nothing was submitted.');}
  finally{if(this.scope()===scope)this.busy.set(false);}
 }
 private async lookup(ref:Pending,s:string,ack?:string){
  const r=await this.api.get(this.base()+'/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,draftReceiptLookup);
  if(this.scope()!==s)return;
  const x=r.receipt;
  const status=ref.action==='DRAFT'?'DRAFT':ref.action==='SHARE'?'SHARED_FOR_REVIEW':ref.action==='WITHDRAW'?'WITHDRAWN':'RESOLVED';
  if(!x||!this.key||x.actorUserId!==this.session.current()?.userId||x.engagementId!==this.id()||
    x.requestId!==ref.requestId||x.requestHash!==ref.requestHash||x.reviewBasis!==ref.reviewBasis||x.deliverableId!==ref.deliverableId||
    x.sha256!==ref.sha256||x.action!==ref.action||x.status!==status||ref.reviewId&&x.reviewId!==ref.reviewId||
    ref.recipientId&&x.recipientId!==ref.recipientId||ref.commentId&&x.commentId!==ref.commentId||
    ack&&ack!==(ref.action==='DRAFT'?x.deliverableId:x.reviewId))throw new Error();
  sessionStorage.removeItem(this.key);this.pending.set(null);this.editing.set(null);this.narrative.set('');this.selected.set({});
  this.notice.set('Verified the original '+(x.action==='DRAFT'?'unsigned draft':x.action==='SHARE'?'single-recipient portal share':x.action==='WITHDRAW'?'withdrawal':'comment resolution')+' receipt.');
  this.view.reload();
 }
 async execute(){
  const p=this.proof(),s=this.scope(),key=this.key;
  if(!p||!s||!key||!this.ready()||this.pending()||this.busy()||!this.reviewed())return;
  const ref:Pending={action:p.action,requestId:p.requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,deliverableId:p.draft.deliverableId,
   sha256:p.draft.sha256,reviewId:p.reviewId,commentId:p.commentId,recipientId:p.recipientId};
  try{sessionStorage.setItem(key,JSON.stringify(ref));}catch{this.notice.set('Could not retain a receipt reference. Nothing was submitted.');return;}
  this.pending.set(ref);this.reset();this.busy.set(true);
  try{
   const r=await this.api.command(this.path(p.action,p.draft.deliverableId,p.commentId,false),{requestId:p.requestId,...p.fields,reviewed:true,
    reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash});
   if(this.scope()!==s)return;if(!r.ok)throw new Error();
   let ack:string|undefined;
   if(p.action==='DRAFT')ack=obj({deliverableId:guid})(r.value,'original draft acknowledgement').deliverableId;
   else if(p.action==='SHARE')ack=guid(r.value,'original share acknowledgement');
   else if(r.value!==true)throw new Error();
   await this.lookup(ref,s,ack);
  }catch{if(this.scope()===s)this.notice.set('Outcome unconfirmed. Check the original receipt without resending.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
 async recover(){
  const ref=this.pending(),s=this.scope();if(!ref||!s||this.busy())return;
  this.busy.set(true);
  try{await this.lookup(ref,s);}
  catch{if(this.scope()===s)this.notice.set('No exact original actor-owned receipt was verified. Do not resend.');}
  finally{if(this.scope()===s)this.busy.set(false);}
 }
}
