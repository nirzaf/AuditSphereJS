import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,nullable,obj,sha256 } from '../../core/decode';
import { decodeRepresentationLookup,decodeRepresentationPreview,decodeStaffRepresentations,representationAction,representationKind,version,
 type RepresentationPreview,type RepresentationAction } from '../portal/native-representation-contracts';
import { downloadRepresentation,verifyRepresentationBytes } from '../portal/native-representation-docx';

const reference=obj({action:representationAction,requestId:guid,deliverableId:guid,mandateId:nullable(guid),version,
  reviewBasis:sha256,requestHash:sha256,sourceDigest:sha256,artifactSha256:sha256});
type Reference=ReturnType<typeof reference>;
type RepresentationDraft=ReturnType<typeof decodeStaffRepresentations>['drafts'][number];

@Component({
 imports:[...SHARED],
 template:`
  <audit-page-header title="Unsigned representation drafts" description="A scoped pre-issue candidate grounded in the current approved planning and independently reviewed uncorrected differences. This does not establish whole-audit readiness or authorize signing, certification, issue or release." />
  <p>Sharing exposes only these exact draft bytes to the currently mandated named management representative in the portal. No provider notification or external delivery occurs here.</p>
  <button type="button" [disabled]="busy()||view.loading()" (click)="refresh()">Refresh exact representation scope</button>
  <audit-state [loading]="view.loading()" [error]="view.error()" label="current unsigned representation scope" />
  @if(view.data();as x){
    @if(x.canPrepare&&!pending()){
      <button type="button" [disabled]="busy()||!ready()" (click)="prepare('DRAFT')">Preview exact unsigned representation</button>
    }
    @if(x.mandate;as target){<p>Named representative: {{target.recipientLabel}}. Only this current mandate is available.</p>}
    @for(d of x.drafts;track d.deliverableId){
      <article [attr.data-representation-id]="d.deliverableId">
        <h2>Unsigned representation draft · version {{d.version}}</h2>
        <p>{{d.fileName}} · SHA-256 <code>{{d.sha256}}</code></p>
        <p>{{d.reviewId?'Shared in this portal only.':d.current?'Current exact draft, not shared.':'Historical draft; not available for review or disclosure.'}}</p>
        @if(d.acknowledgedAt){<p>Exact draft acknowledgment retained; not signed.</p>}
        @if(d.current){
          <button type="button" [disabled]="busy()||!!pending()" (click)="getFile(d)">Verify and download exact unsigned DOCX</button>
        }
        @if(x.canShare&&x.mandate&&d.canShare&&!pending()){
          <button type="button" [disabled]="!verifiedFor(d)||busy()||!ready()" (click)="prepare('SHARE',d)">Preview exact share to named representative</button>
        }
      </article>
    }@empty{<p>No current authorized unsigned representation draft has been recorded.</p>}
  }
  @if(preview();as p){
    <section aria-label="Exact unsigned representation review">
      <h2>{{p.action==='DRAFT'?'Review the exact draft candidate':'Review the exact draft and named portal audience'}}</h2>
      @if(p.model;as basis){
      <p>{{basis.clientName}} · {{basis.periodStart}} to {{basis.periodEnd}}.</p>
      <p>Reviewed template SHA-256 <code>{{basis.templateSha256}}</code></p>
      <p>{{basis.uncorrectedCount}} reviewed items in this retained aggregate · gross {{basis.grossUncorrected}} {{basis.currency}} · net {{basis.netUncorrected}} {{basis.currency}}.</p>
      <p>Materiality <code>{{basis.materialityAssessmentId}}</code>; independent aggregate review <code>{{basis.differenceReviewId}}</code>.</p>
      @for(section of basis.approvedTemplateSections;track $index){
        <div><h3>{{section.heading}}</h3>@for(paragraph of section.paragraphs;track $index){<p>{{paragraph}}</p>}</div>
      }
      }
      @if(p.recipientLabel){<p>Portal disclosure only to {{p.recipientLabel}} under the exact current mandate.</p>}
      <p>DOCX version {{p.version}} · SHA-256 <code>{{p.artifactSha256}}</code></p>
      <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)" />
        I reviewed this exact unsigned draft and action.</label>
      <button type="button" [disabled]="busy()||!assent()" (click)="submit()">
        {{p.action==='DRAFT'?'Record reviewed unsigned representation':'Share unsigned draft in this portal only'}}
      </button>
      <button type="button" [disabled]="busy()" (click)="cancel()">Cancel preview</button>
    </section>
  }
  @if(pending()){
    <p role="alert">Outcome unconfirmed. Check only the original actor receipt; do not submit again.</p>
    <button type="button" [disabled]="busy()" (click)="recover()">Read original representation receipt</button>
  }
  <p role="status">{{notice()}}</p>
 `,
 styles:`article,section{padding:1rem;border:1px solid currentColor;margin-block:1rem}label{display:block;margin-block:.65rem}
 code,p{overflow-wrap:anywhere}button{margin-block:.3rem}button:focus-visible{outline:2px solid currentColor;outline-offset:2px}`,
})
export class NativeStaffRepresentation {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 private readonly id=routeGuid();
 private readonly actor=computed(()=>{const a=this.session.current();return a?.staff?a:null;});
 private readonly owner=computed(()=>{
   const a=this.actor();return a&&this.id()?JSON.stringify([this.id(),a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 private readonly endpoint=computed(()=>'/api/ui/engagements/'+this.id()+'/native-representation');
 readonly view=this.api.resource(()=>this.owner()?this.endpoint():null,(v,p)=>{
  const model=decodeStaffRepresentations(v,p);if(model.engagementId!==this.id())throw new Error('Wrong engagement.');return model;
 });
 readonly pending=signal<Reference|null>(null);
 readonly preview=signal<RepresentationPreview|null>(null);
 readonly assent=signal(false);
 readonly notice=signal('');
 readonly busy=signal(false);
 readonly ready=signal(false);
 private readonly verified=signal<Readonly<{deliverableId:string;sha256:string}>|null>(null);
 private key:string|null=null;
 private transfer:AbortController|null=null;
 constructor(){
  effect(()=>{const s=this.owner();untracked(()=>{
   this.transfer?.abort();this.transfer=null;this.key=null;this.pending.set(null);this.busy.set(false);this.ready.set(false);
   this.verified.set(null);this.cancel();this.notice.set('');if(s)void this.restore(s);
  });});
 }
 private async restore(scope:string){
  try{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
    const key='representation-staff:'+Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
    if(this.owner()!==scope)return;
    const saved=sessionStorage.getItem(key);
    if(saved){if(saved.length>1000)throw new Error();this.pending.set(reference(JSON.parse(saved),'original reviewed representation'));}
    this.key=key;this.ready.set(true);
  }catch{if(this.owner()===scope)this.notice.set('Receipt storage is unavailable. No representation action was submitted.');}
 }
 cancel(){this.assent.set(false);this.preview.set(null);}
 refresh(){this.cancel();this.verified.set(null);this.view.reload();}
 verifiedFor(d:RepresentationDraft){const v=this.verified();return v!==null&&v.deliverableId===d.deliverableId&&v.sha256===d.sha256;}
 private current(d:RepresentationDraft){return d.current&&!!this.view.data()?.drafts.includes(d);}
 async getFile(d:RepresentationDraft){
  const scope=this.owner(),request=new AbortController();
  if(!scope||this.busy()||this.pending()||!this.current(d))return;
  this.transfer=request;this.cancel();this.verified.set(null);this.busy.set(true);
  try{
   const blob=await verifyRepresentationBytes(d,undefined,request.signal);
   if(this.owner()!==scope||!this.current(d))return;
   downloadRepresentation(blob,d.fileName);
   this.verified.set({deliverableId:d.deliverableId,sha256:d.sha256});
   this.notice.set('Exact unsigned DOCX checksum verified. Review these downloaded bytes before sharing.');
  }catch{if(this.owner()===scope)this.notice.set('The exact unsigned DOCX could not be verified or downloaded.');}
  finally{if(this.owner()===scope)this.busy.set(false);if(this.transfer===request)this.transfer=null;}
 }
 private writable(v:ReturnType<typeof decodeStaffRepresentations>,action:RepresentationAction,d?:RepresentationDraft){
   return action==='DRAFT' ? v.canPrepare : !!d&&this.current(d)&&this.verifiedFor(d)&&d.canShare&&v.canShare&&!!v.mandate;
 }
 async prepare(action:RepresentationAction,d?:RepresentationDraft){
  const scope=this.owner(),view=this.view.data(),id=this.id(),requestId=crypto.randomUUID();
  if(!scope||!view||!id||!this.ready()||this.busy()||this.pending()||!this.writable(view,action,d))return;
  const audience=action==='SHARE'?view.mandate:null;
  this.cancel();this.notice.set('');this.busy.set(true);
  try{
   const target=action==='DRAFT'?this.endpoint()+'/preview':'/api/ui/deliverables/'+d?.deliverableId+'/native-representation-share/preview';
   const r=await this.api.command(target,{requestId,kind:representationKind,...(audience&&{mandateId:audience.mandateId})});
   if(this.owner()!==scope||this.view.data()!==view)return;
   if(!r.ok)throw new Error();
   const p=decodeRepresentationPreview(r.value,'exact unsigned representation preview');
   if(p.engagementId!==id||p.action!==action||p.requestId!==requestId||p.sourceDigest!==view.sourceDigest||
      (action==='DRAFT'?p.deliverableId!==requestId:
       !d||!audience||p.deliverableId!==d.deliverableId||p.version!==d.version||p.artifactSha256!==d.sha256||
       p.mandateId!==audience.mandateId||p.recipientLabel!==audience.recipientLabel))throw new Error();
   this.preview.set(p);
  }catch{if(this.owner()===scope)this.notice.set('Could not verify the exact draft, reviewed basis or named audience. No action was submitted.');}
  finally{if(this.owner()===scope)this.busy.set(false);}
 }
 private async finish(scope:string,ref:Reference,ack?:string){
  const r=await this.api.get(this.endpoint()+'/receipts/'+ref.requestId+'?action='+ref.action+'&requestHash='+ref.requestHash,decodeRepresentationLookup);
  if(this.owner()!==scope)return;
  const a=this.actor(),v=r.receipt;
  if(!a||!r.found||!v||!this.key||v.actorUserId!==a.userId||v.actorEpoch!==a.generation||v.engagementId!==this.id()||
     Object.entries(ref).some(([k,value])=>v[k as keyof Reference]!==value)||
     (ref.action==='DRAFT'?v.reviewId!==null||ack&&ack!==v.deliverableId:!v.reviewId||ack&&ack!==v.reviewId))throw new Error();
  sessionStorage.removeItem(this.key);this.pending.set(null);this.notice.set(ref.action==='DRAFT'?
    'Verified the exact retained unsigned draft.':'Verified the exact retained portal share.');this.refresh();
 }
 async submit(){
  const p=this.preview(),scope=this.owner(),key=this.key,v=this.view.data();
  const row=v?.drafts.find(d=>d.deliverableId===p?.deliverableId);
  if(!p||!scope||!key||!v||!this.ready()||!this.assent()||this.pending()||this.busy()||p.sourceDigest!==v.sourceDigest||
     !this.writable(v,p.action,row)||p.action==='SHARE'&&p.mandateId!==v.mandate?.mandateId)return;
  const ref=reference(p,'same reviewed representation');
  try{sessionStorage.setItem(key,JSON.stringify(ref));}
  catch{this.notice.set('Could not retain the exact receipt reference. Nothing was submitted.');return;}
  this.pending.set(ref);this.cancel();this.busy.set(true);
  try{
   const target=p.action==='DRAFT'?'/api/ui/engagements/'+this.id()+'/completion/reports':'/api/ui/deliverables/'+p.deliverableId+'/share';
   const result=await this.api.command(target,{kind:representationKind,requestId:p.requestId,
     ...(p.action==='SHARE'&&{mandateId:p.mandateId}),reviewed:true,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash});
   if(this.owner()!==scope)return;
   if(!result.ok)throw new Error();
   const ack=p.action==='DRAFT'?obj({deliverableId:guid})(result.value,'retained unsigned draft').deliverableId:guid(result.value,'retained share');
   await this.finish(scope,ref,ack);
  }catch{if(this.owner()===scope)this.notice.set('Outcome unconfirmed. Check the original receipt; do not resend.');}
  finally{if(this.owner()===scope)this.busy.set(false);}
 }
 async recover(){
  const scope=this.owner(),p=this.pending();
  if(!scope||!p||this.busy())return;
  this.busy.set(true);
  try{await this.finish(scope,p);}
  catch{if(this.owner()===scope)this.notice.set('No exact original actor receipt verified. Do not resend.');}
  finally{if(this.owner()===scope)this.busy.set(false);}
 }
}
