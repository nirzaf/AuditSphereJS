import { Component,computed,effect,inject,input,signal,untracked } from '@angular/core';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { guid,nullable,obj,oneOf,sha256 } from '../../core/decode';
import { decodeScopedRepresentationScan,exactScope,scanFileName,type ScopedRepresentationScan } from './native-representation-scan-contracts';
import { downloadRetainedScan,inspectRetainedScan,reviewSelectedPdf } from './native-representation-scan-pdf';

type PortalTarget={deliverableId:string;reviewId:string;engagementId:string;letterSha256:string};
const reference=obj({kind:oneOf('UPLOAD','VERIFY'),deliverableId:guid,reviewId:guid,letterSha256:sha256,newSha256:sha256,scanId:nullable(guid),
 reasonSha256:nullable(sha256)});
type Pending=ReturnType<typeof reference>;
const hash=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),
 b=>b.toString(16).padStart(2,'0')).join('');
const usableReason=(v:string)=>v.length>=10&&v.length<=2000;
const uploadPath=(d:string)=>'/api/ui/portal/documents/'+d+'/signed-representation';
const verifyPath=(s:string)=>'/api/ui/representation-scans/'+s+'/verify';

@Component({
 selector:'audit-native-representation-scan',
 imports:[...SHARED],
 template:`
 @if(staff()){<audit-page-header title="Manual review of a representation PDF" description="Checks only the protected PDF for this exact acknowledged draft. It does not verify a person, their authority, or a cryptographic signature, and does not issue or release anything." />}
 <section aria-label="Exact synthetic representation scan">
  <h2>Representation scan (synthetic pilot)</h2>
  <p>Only the exact current acknowledged unsigned draft is in scope. A scan does not establish a valid signature, signer identity, certification, audit readiness or release.</p>
  <audit-state [loading]="view.loading()" [error]="view.error()" label="current authorized synthetic scan" />
  @if(view.data();as v){
   @if(v.scan;as s){
    <article [attr.data-representation-scan-id]="s.scanId">
     <h3>Exact retained representation PDF</h3>
     @if(staff()&&s.signatory){<p>Name recorded on the scan (not identity verified): {{s.signatory}}</p>}
     <p>Protected SHA-256: <code>{{s.scanSha256}}</code> · {{s.byteCount}} bytes.</p>
     @if(s.status==='MANUALLY_VERIFIED'){
      <p>Manual Partner review retained. No identity or digital signature was verified.</p>
     }@else{
      <p>Exact scan retained for independent staff review.</p>
     }
     @if(staff()&&!pending()){
      <button type="button" [disabled]="busy()" (click)="download(v)">Verify and download exact retained PDF</button>
      @if(v.canVerify&&inspected(v)){
       <label>Manual Partner review reason <textarea #why maxlength="2000" [disabled]="busy()" [value]="reason()" (input)="changeReason(why.value)"></textarea></label>
       <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)" />
        I inspected the downloaded PDF and am recording a manual review only.</label>
       <button type="button" [disabled]="busy()||!ready()||!assent()||!reasonAllowed()" (click)="verify(v)">Record manual Partner review</button>
      }
     }
    </article>
   }@else if(!staff()&&v.canUpload&&!pending()){
    <p>Use one readable PDF up to 10 MiB. This upload is for protected review only; it does not certify who signed it or send it to any provider.</p>
    <label>Local synthetic representation PDF <input type="file" accept="application/pdf,.pdf" [disabled]="busy()" (change)="choose($event)" /></label>
    <p>Current named mandate: {{v.authorizedSignatory}}</p>
    <label>Name recorded on the PDF <input #name maxlength="200" [value]="signatory()" [disabled]="busy()" (input)="changeName(name.value)" /></label>
    @if(selected();as selectedFile){<p>Selected PDF SHA-256 <code>{{selectedFile.digest}}</code>.</p>}
    @if(selected()&&signatory().trim()===v.authorizedSignatory){
     <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)" />
       I reviewed these exact PDF bytes and entered the name shown on the scan.</label>
     <button type="button" [disabled]="!ready()||busy()||!assent()" (click)="upload(v)">Record this exact scoped representation scan</button>
    }
   }@else{<p>No retained scan is available for this exact draft and current role.</p>}
  }
  @if(pending()){
    <p role="alert">The original outcome is unconfirmed. Only read the current exact retained state; do not submit again.</p>
    <button type="button" [disabled]="busy()" (click)="recover()">{{staff()?'Read exact retained Partner review':'Read exact retained portal scan'}}</button>
  }
  <p role="status">{{notice()}}</p>
 </section>
 `,
 styles:`section{border:1px solid currentColor;padding:1rem;margin-block:1rem}code,p{overflow-wrap:anywhere}label{display:block;margin-block:.65rem}
 button{margin-block:.4rem}button:focus-visible{outline:2px solid currentColor;outline-offset:2px}`,
})
export class NativeRepresentationScan {
 readonly target=input<PortalTarget|null>(null);
 private readonly id=routeGuid('deliverableId');
 private readonly engagement=routeGuid();
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 readonly staff=computed(()=>!this.target()&&!!this.session.current()?.staff);
 private readonly mode=computed(()=>this.staff()?'VERIFY':this.target()&&this.session.current()?.staff===false?'UPLOAD':null);
 private readonly identity=computed(()=>{
   const t=this.target(),a=this.session.current(),m=this.mode(),id=this.id(),g=this.engagement();
   if(!m||!a)return null;
   if(m==='VERIFY'&&id&&g)return {actor:a,mode:m,expected:{deliverableId:id,engagementId:g}};
   if(m==='UPLOAD'&&t)return {actor:a,mode:m,expected:t};
   return null;
 });
 private readonly owner=computed(()=>{
   const i=this.identity();return i?JSON.stringify([i.mode,i.expected,i.actor.firmId,i.actor.userId,i.actor.generation,this.session.invalidation()]):null;
 });
 private readonly endpoint=computed(()=>{
  const i=this.identity();if(!i)return null;
  return i.mode==='UPLOAD'?'/api/ui/portal/native-representations/'+i.expected.deliverableId+'/native-scan':
    '/api/ui/deliverables/'+i.expected.deliverableId+'/native-representation-scan';
 });
 private readonly decode=(value:unknown,p:string)=>{
  const i=this.identity();if(!i)throw new Error('Current scope required.');
  return exactScope(decodeScopedRepresentationScan(value,p,i.mode==='VERIFY'),i.expected);
 };
 readonly view=this.api.resource(()=>this.endpoint(),this.decode);
 readonly busy=signal(false);
 readonly ready=signal(false);
 readonly assent=signal(false);
 readonly signatory=signal('');
 readonly reason=signal('');
 readonly reasonAllowed=computed(()=>usableReason(this.reason().trim()));
 readonly selected=signal<{file:File;digest:string}|null>(null);
 readonly notice=signal('');
 readonly pending=signal<Pending|null>(null);
 private readonly checked=signal<{scanId:string;sha256:string}|null>(null);
 private key:string|null=null;
 private reader:AbortController|null=null;
 constructor(){
  effect(()=>{const s=this.owner();untracked(()=>{
    this.key=null;this.ready.set(false);this.pending.set(null);this.busy.set(false);this.assent.set(false);this.selected.set(null);
    this.signatory.set('');this.reason.set('');this.checked.set(null);this.notice.set('');this.reader?.abort();this.reader=null;
    if(s)void this.restore(s);
  });});
 }
 private async restore(s:string){
  try{
   const key='representation-scan:'+await hash(s);if(this.owner()!==s)return;
   const prior=sessionStorage.getItem(key);
   if(prior){if(prior.length>900)throw new Error();this.pending.set(reference(JSON.parse(prior),'original retained scan and review'));}
   this.key=key;this.ready.set(true);
  }catch{if(this.owner()===s)this.notice.set('Receipt storage is unavailable. No action was recorded.');}
 }
 changeName(v:string){this.signatory.set(v);this.assent.set(false);}
 changeReason(v:string){this.reason.set(v);this.assent.set(false);}
 inspected(v:ScopedRepresentationScan){const x=this.checked(),scan=v.scan;return !!x&&!!scan&&x.scanId===scan.scanId&&x.sha256===scan.scanSha256;}
 async choose(e:Event){
   const f=(e.target as HTMLInputElement).files?.item(0),s=this.owner();
   if(!s||this.busy()||this.pending()||this.staff())return;
   this.assent.set(false);this.selected.set(null);
   if(!f)return;
   this.busy.set(true);this.notice.set('');
   try{const digest=await reviewSelectedPdf(f);if(this.owner()===s)this.selected.set({file:f,digest});}
   catch{if(this.owner()===s)this.notice.set('Choose one recognizable PDF of at most 10 MiB. Nothing was uploaded.');}
   finally{if(this.owner()===s)this.busy.set(false);}
 }
 async download(v:ScopedRepresentationScan){
  const s=this.owner(),scan=v.scan,reader=new AbortController();
  if(!this.staff()||!s||!scan||this.busy()||this.pending()||this.view.data()!==v)return;
  this.reader=reader;this.assent.set(false);this.checked.set(null);this.busy.set(true);
  const fileName=scanFileName(scan.scanId);
  try{
   const blob=await inspectRetainedScan({fileName,scanId:scan.scanId,sha256:scan.scanSha256,byteCount:scan.byteCount},reader.signal);
   if(this.owner()!==s||this.view.data()!==v)return;
   downloadRetainedScan(blob,fileName);this.checked.set({scanId:scan.scanId,sha256:scan.scanSha256});
   this.notice.set('Exact PDF checksum verified. Inspect the downloaded scan before recording a manual review.');
  }catch{if(this.owner()===s)this.notice.set('The exact retained PDF could not be verified or downloaded.');}
  finally{if(this.owner()===s)this.busy.set(false);if(this.reader===reader)this.reader=null;}
 }
 private async getCurrent(s:string){
  const endpoint=this.endpoint();if(!endpoint)throw new Error();
  const v=await this.api.get(endpoint,this.decode);
  if(this.owner()!==s)throw new Error();
  return v;
 }
 private signature(v:ScopedRepresentationScan){return {deliverableId:v.deliverableId,reviewId:v.reviewId,letterSha256:v.letterSha256};}
 private store(p:Pending){
  if(!this.key)throw new Error();
  sessionStorage.setItem(this.key,JSON.stringify(p));this.pending.set(p);this.assent.set(false);
 }
 private async finish(p:Pending,s:string,ack?:string){
  const fresh=exactScope(await this.getCurrent(s),p),scan=fresh.scan;
  if(!this.key||!scan||scan.scanSha256!==p.newSha256||
     (p.kind==='UPLOAD'?!!ack&&scan.scanId!==ack:
       scan.scanId!==p.scanId||!scan.verificationId||!!ack&&scan.verificationId!==ack||
       scan.verificationActorUserId!==this.identity()?.actor.userId||scan.verificationReasonSha256!==p.reasonSha256))throw new Error();
  sessionStorage.removeItem(this.key);this.pending.set(null);this.checked.set(null);this.selected.set(null);this.reason.set('');this.signatory.set('');
  this.notice.set(p.kind==='UPLOAD'?'Verified the exact retained portal scan.':'Verified the exact retained independent Partner review.');
  this.view.reload();
 }
 async upload(v:ScopedRepresentationScan){
  const s=this.owner(),file=this.selected(),name=this.signatory().trim();
  if(this.staff()||!s||!this.ready()||this.busy()||this.pending()||!this.assent()||!file||!v.canUpload||v.scan||this.view.data()!==v||
     name!==v.authorizedSignatory)return;
  this.busy.set(true);
  try{
   const p:Pending={...this.signature(v),kind:'UPLOAD',newSha256:file.digest,scanId:null,reasonSha256:null};
   const fresh=exactScope(await this.getCurrent(s),p);
   if(!this.assent()||this.selected()!==file||name!==this.signatory().trim()||!fresh.canUpload||fresh.scan||name!==fresh.authorizedSignatory)throw new Error();
   const form=new FormData();form.append('file',file.file);form.append('expectedHash',v.letterSha256);form.append('signatory',name);
   this.store(p);
   const r=await this.api.upload(uploadPath(v.deliverableId),form);
   if(this.owner()!==s)return;
   if(!r.ok)throw new Error();
   await this.finish(p,s,guid(r.value,'exact retained scan'));
  }catch{if(this.owner()===s)this.notice.set(this.pending()?'Upload outcome unconfirmed. Read the retained scan without uploading again.':'Current draft or mandate could not be verified. Nothing was uploaded.');}
  finally{if(this.owner()===s)this.busy.set(false);}
 }
 async verify(v:ScopedRepresentationScan){
  const s=this.owner(),scan=v.scan,reason=this.reason().trim();
  if(!this.staff()||!s||!this.ready()||!v.canVerify||!scan||scan.status!=='PENDING'||this.view.data()!==v||!this.inspected(v)||
     this.busy()||this.pending()||!this.assent()||!usableReason(reason))return;
  this.busy.set(true);
  try{
   const p:Pending={...this.signature(v),kind:'VERIFY',newSha256:scan.scanSha256,scanId:scan.scanId,reasonSha256:await hash(reason)};
   const fresh=exactScope(await this.getCurrent(s),p);
   if(!this.assent()||reason!==this.reason().trim()||!fresh.canVerify||fresh.scan?.status!=='PENDING'||fresh.scan.scanId!==scan.scanId||fresh.scan.scanSha256!==p.newSha256)throw new Error();
   this.store(p);
   const r=await this.api.command(verifyPath(scan.scanId),{expectedSha256:scan.scanSha256,reason,reviewed:true});
   if(this.owner()!==s)return;
   if(!r.ok)throw new Error();
   await this.finish(p,s,guid(r.value,'exact retained Partner review'));
  }catch{if(this.owner()===s)this.notice.set(this.pending()?'Review outcome unconfirmed. Read the retained review; do not resend.':'The current exact review scope could not be verified. Nothing was recorded.');}
  finally{if(this.owner()===s)this.busy.set(false);}
 }
 async recover(){
  const p=this.pending(),s=this.owner();if(!p||!s||this.busy())return;
  this.busy.set(true);
  try{await this.finish(p,s);}
  catch{if(this.owner()===s)this.notice.set('No exact current outcome was verified. Do not resend.');}
  finally{if(this.owner()===s)this.busy.set(false);}
 }
}
