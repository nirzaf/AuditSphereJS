import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { guid,obj,sha256 } from '../../core/decode';
import { SHARED } from '../../core/ui';
import { decodeClientRepresentations,representationRoot,type RepresentationDocument } from './native-representation-contracts';
import { downloadRepresentation,verifyRepresentationBytes } from './native-representation-docx';
import { NativeRepresentationScan } from './native-representation-scan';

const pendingDecoder=obj({reviewId:guid,deliverableId:guid,sha256});
type Pending=ReturnType<typeof pendingDecoder>;

@Component({
 imports:[NativeRepresentationScan,...SHARED],
 template:`
  <audit-page-header title="Unsigned representation drafts" description="Only drafts shared to your current authorized portal account appear here. Acknowledging a draft is not signing, certifying, issuing or releasing it." />
  <p>This is a scoped pre-issue candidate, not a whole-audit status. No provider notification or external delivery is represented.</p>
  <button type="button" [disabled]="busy()||view.loading()" (click)="refresh()">Refresh exact shared drafts</button>
  <audit-state [loading]="view.loading()" [error]="view.error()" label="current scoped unsigned representation drafts" />
  @if(view.data();as data){
    <section aria-label="Exact unsigned representation drafts">
      @for(d of data.documents;track d.reviewId){
        <article [attr.data-representation-review-id]="d.reviewId">
          <h2>Unsigned representation draft · version {{d.version}}</h2>
          <p>{{d.fileName}}</p>
          <p>Exact SHA-256: <code>{{d.sha256}}</code></p>
          <button type="button" [disabled]="busy()||!!pending()" (click)="getFile(d)">Verify and download exact unsigned DOCX</button>
          @if(d.acknowledgedAt){
            <p>Acknowledged in this portal only.</p>
            @if(d.nativeRepresentationScanAvailable){
              <button type="button" [disabled]="!!scanReviewId()" (click)="scanReviewId.set(d.reviewId)">Open exact representation scan pilot</button>
              @if(scanReviewId()===d.reviewId){
                <audit-native-representation-scan [target]="{deliverableId:d.deliverableId,reviewId:d.reviewId,engagementId:data.engagementId,letterSha256:d.sha256}" />
              }
            }
          }
          @else if(verifiedFor(d)&&!pending()){
            <label><input type="checkbox" [checked]="assent()===d.reviewId" [disabled]="busy()" (change)="assent.set($any($event.target).checked?d.reviewId:null)" />
              I reviewed the downloaded unsigned draft.</label>
            <button type="button" [disabled]="busy()||assent()!==d.reviewId" (click)="acknowledge(d)">Acknowledge this exact unsigned draft</button>
          }
        </article>
      }@empty{<p>No currently authorized unsigned representation drafts are available.</p>}
    </section>
  }
  @if(pending()){
    <p role="alert">The outcome is unconfirmed. Read the retained acknowledgment without submitting again.</p>
    <button type="button" [disabled]="busy()" (click)="recover()">Read exact portal acknowledgment</button>
  }
  <p role="status">{{notice()}}</p>
 `,
 styles:`article{padding:1rem;border:1px solid currentColor;margin-block:1rem}p,code{overflow-wrap:anywhere}label{display:block;margin-block:.65rem}
 button{margin-block:.3rem}button:focus-visible{outline:2px solid currentColor;outline-offset:2px}`,
})
export class NativePortalRepresentations {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 private readonly owner=computed(()=>{
   const a=this.session.current();return a&&!a.staff?JSON.stringify([a.firmId,a.userId,a.generation,this.session.invalidation()]):null;
 });
 readonly view=this.api.resource(()=>this.owner()?representationRoot:null,decodeClientRepresentations);
 readonly busy=signal(false);
 readonly notice=signal('');
 readonly assent=signal<string|null>(null);
 readonly scanReviewId=signal<string|null>(null);
 readonly pending=signal<Pending|null>(null);
 private readonly verified=signal<Pending|null>(null);
 private key:string|null=null;
 private transfer:AbortController|null=null;
 constructor(){
  effect(()=>{const scope=this.owner();untracked(()=>{
   this.transfer?.abort();this.transfer=null;this.scanReviewId.set(null);this.key=null;this.pending.set(null);this.busy.set(false);this.assent.set(null);this.verified.set(null);this.notice.set('');
   if(scope)void this.restore(scope);
  });});
 }
 private async restore(scope:string){
  try{
   const hashed=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
   const key='representation-portal-ack:'+Array.from(new Uint8Array(hashed),b=>b.toString(16).padStart(2,'0')).join('');
   if(this.owner()!==scope)return;
   const prior=sessionStorage.getItem(key);
   if(prior){if(prior.length>512)throw new Error();this.pending.set(pendingDecoder(JSON.parse(prior),'retained exact acknowledgment'));}
   this.key=key;
  }catch{if(this.owner()===scope)this.notice.set('Receipt storage is unavailable. No acknowledgment was submitted.');}
 }
 refresh(){this.scanReviewId.set(null);this.verified.set(null);this.assent.set(null);this.view.reload();}
 private matches(d:RepresentationDocument,r:Pending){return d.reviewId===r.reviewId&&d.deliverableId===r.deliverableId&&d.sha256===r.sha256;}
 verifiedFor(d:RepresentationDocument){const v=this.verified();return !!v&&this.matches(d,v);}
 private exact(d:RepresentationDocument){return !!this.view.data()?.documents.includes(d);}
 async getFile(d:RepresentationDocument){
  const scope=this.owner(),request=new AbortController();
  if(!scope||this.busy()||this.pending()||!this.exact(d))return;
  this.transfer=request;this.verified.set(null);this.assent.set(null);this.busy.set(true);this.notice.set('');
  try{
   const blob=await verifyRepresentationBytes(d,d.reviewId,request.signal);
   if(this.owner()!==scope||!this.exact(d))return;
   downloadRepresentation(blob,d.fileName);
   this.verified.set({reviewId:d.reviewId,deliverableId:d.deliverableId,sha256:d.sha256});
   this.notice.set('Exact unsigned DOCX checksum verified. Review the downloaded file before acknowledging.');
  }catch{if(this.owner()===scope)this.notice.set('The unsigned DOCX could not be verified or downloaded.');}
  finally{if(this.owner()===scope)this.busy.set(false);if(this.transfer===request)this.transfer=null;}
 }
 private async current(scope:string,p:Pending){
  const v=await this.api.get(representationRoot,decodeClientRepresentations);
  if(this.owner()!==scope)throw new Error();
  const d=v.documents.find(doc=>this.matches(doc,p));if(!d)throw new Error();
  return d;
 }
 private async finish(scope:string,p:Pending){
   const exact=await this.current(scope,p);
   if(!exact.acknowledgedAt||!this.key)throw new Error();
   sessionStorage.removeItem(this.key);this.pending.set(null);this.notice.set('Verified the retained acknowledgment of this exact unsigned draft.');this.refresh();
 }
 async acknowledge(d:RepresentationDocument){
  const scope=this.owner(),key=this.key;
  if(!scope||!key||this.busy()||this.pending()||!this.exact(d)||d.acknowledgedAt||!this.verifiedFor(d)||this.assent()!==d.reviewId)return;
  const ref={deliverableId:d.deliverableId,reviewId:d.reviewId,sha256:d.sha256};
  this.busy.set(true);
  try{
    const exact=await this.current(scope,ref);
    if(this.owner()!==scope||this.key!==key||this.pending()||!this.exact(d)||!this.verifiedFor(d)||this.assent()!==d.reviewId)throw new Error();
    if(exact.acknowledgedAt){this.refresh();return;}
    sessionStorage.setItem(key,JSON.stringify(ref));this.pending.set(ref);this.assent.set(null);
    const r=await this.api.command(representationRoot+'/'+d.reviewId+'/acknowledge',{sha256:d.sha256,reviewed:true});
    if(this.owner()!==scope)return;
    if(!r.ok||r.value!==true)throw new Error();
    await this.finish(scope,ref);
  }catch{if(this.owner()===scope)this.notice.set(this.pending()?'Acknowledgment unconfirmed. Read the retained acknowledgment; do not resend.':'Could not verify current acknowledgment scope. Nothing was submitted.');}
  finally{if(this.owner()===scope)this.busy.set(false);}
 }
 async recover(){
  const scope=this.owner(),p=this.pending();if(!scope||!p||this.busy())return;
  this.busy.set(true);
  try{await this.finish(scope,p);}
  catch{if(this.owner()===scope)this.notice.set('No acknowledgment of this exact draft is verified. Do not resend.');}
  finally{if(this.owner()===scope)this.busy.set(false);}
 }
}
