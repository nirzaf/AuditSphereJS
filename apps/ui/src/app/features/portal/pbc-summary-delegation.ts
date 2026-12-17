import { Component,computed,effect,inject,input,output,signal,untracked } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { guid,obj,sha256 } from '../../core/decode';
import { delegationAction,delegationLookup,delegationPreview,delegationSummary,type DelegationAction,type DelegationOwner,type DelegationPreview } from './pbc-summary-delegation-contracts';

type StaffCandidate={id:string;membershipId:string;name:string};
type Reviewed={action:DelegationAction;target:string;name:string;summary:string|null;expiresAt:string|null;fields:Record<string,string>};
type Preview=Reviewed & DelegationPreview;
const pendingRef=obj({requestId:guid,requestHash:sha256,action:delegationAction,target:guid});
const hash=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const exact=(v:unknown,fields:Record<string,string>)=>v!==null&&typeof v==='object'&&Object.keys(v).length===Object.keys(fields).length&&Object.entries(fields).every(([k,x])=>(v as Record<string,unknown>)[k]===x);

@Component({
 selector:'audit-pbc-summary-delegation',
 imports:[MatButtonModule],
 template:`
 <section aria-label="Summary-only delegation">
   <h3>Summary-only delegation</h3>
   <p>Only the approved summary, request identifier and due date can be shared. No conversation, files, replies, financial access or further delegation is granted.</p>
   @if(staffCandidates();as roster){
     <p>Approve a summary for one named client member. This permit does not grant access. The primary request owner must separately approve delegation; any resulting access expires with the permit, after at most seven days.</p>
     <label>Named summary recipient<select aria-label="Named summary recipient" #member [value]="recipient()" [disabled]="busy()||!!pending()" (change)="recipient.set(member.value);reset()"><option value="">Select one member</option>
       @for(u of roster;track u.membershipId){<option [value]="u.membershipId">{{u.name}}</option>}
     </select></label>
     <label>Summary to share<input aria-label="Summary to share" type="text" #short maxlength="500" [value]="summary()" [disabled]="busy()||!!pending()" (input)="summary.set(short.value);reset()"/></label>
     <button matButton type="button" (click)="permit()" [disabled]="!ready()||busy()||!!pending()||!recipient()||!summary().trim()">Preview summary permit</button>
   }
   @if(owner();as o){
     @if(o.canManageDelegations){
       @for(x of o.candidates;track x.permitId){
         <article [attr.data-permit-id]="x.permitId"><p>{{x.name}} · approved summary: {{x.summary}} · expires <time [dateTime]="x.expiresAt">{{x.expiresAt}}</time></p>
         <button matButton type="button" (click)="previewDelegate(x)" [disabled]="!ready()||busy()||!!pending()">Preview this summary delegation</button></article>
       }@empty{<p>No approved summary sharing choices are currently available.</p>}
       @for(x of o.delegations;track x.id){
         <article [attr.data-delegation-id]="x.id"><p>{{x.name}} · expires <time [dateTime]="x.expiresAt">{{x.expiresAt}}</time></p>
         <button matButton type="button" (click)="previewRevoke(x)" [disabled]="!ready()||busy()||!!pending()">Preview revoking summary access</button></article>
       }
     }
   }
   @if(proof();as p){
     <div class="panel" aria-label="Review exact summary delegation action">
       <p>Request <code>{{requestId()}}</code> · {{p.name}}</p>
       @if(p.summary){<p>{{p.summary}}</p>}
       @if(p.expiresAt){<p>Expiry <time [dateTime]="p.expiresAt">{{p.expiresAt}}</time></p>}
       <p>{{p.action==='PERMIT'?'This permits the owner to grant summary access; it is not yet shared.':p.action==='DELEGATE'?'The named member will be able to read only this summary until revoked or expired.':'Revoke the named member’s summary access.'}}</p>
       <label><input type="checkbox" #ok [checked]="reviewed()" (change)="reviewed.set(ok.checked)"/> I reviewed the exact recipient and scope.</label>
       <button matButton type="button" (click)="send()" [disabled]="!reviewed()||busy()">Confirm reviewed {{p.action==='PERMIT'?'permit':p.action==='DELEGATE'?'summary access':'revocation'}}</button>
     </div>
   }
   @if(pending()){
     <button matButton type="button" (click)="recover()" [disabled]="busy()">Check original summary access receipt</button>
   }
   <p role="status">{{notice()}}</p>
 </section>`,
})
export class PbcSummaryDelegation {
 private readonly api=inject(Api);
 private readonly session=inject(SessionService);
 readonly requestId=input.required<string>();
 readonly staffCandidates=input<readonly StaffCandidate[]|null>(null);
 readonly owner=input<DelegationOwner|null>(null);
 readonly refreshRequested=output<void>();
 readonly recipient=signal(''); readonly summary=signal('');
 readonly busy=signal(false); readonly ready=signal(false); readonly reviewed=signal(false);
 readonly proof=signal<Preview|null>(null);
 readonly pending=signal<ReturnType<typeof pendingRef>|null>(null);
 readonly notice=signal('');
 private readonly scope=computed(()=>{
   const a=this.session.current(),mode=this.staffCandidates()!==null?'staff':this.owner()?.canManageDelegations?'owner':null;
   return a&&mode&&(mode==='staff'?a.staff:a.staff===false&&a.nativePortalAccount)?
     JSON.stringify([mode,a.userId,a.firmId,a.generation,this.session.invalidation(),this.requestId()]):null;
 });
 private readonly base=computed(()=>this.staffCandidates()!==null?
   '/api/ui/pbc-requests/'+this.requestId()+'/native-delegation-permits':
   '/api/ui/portal/requests/'+this.requestId()+'/delegations');
 private key:string|null=null;
 constructor(){
   effect(()=>{const scope=this.scope();untracked(()=>{this.key=null;this.pending.set(null);this.ready.set(false);this.busy.set(false);
      this.recipient.set('');this.summary.set('');this.notice.set('');this.reset();if(scope)void this.restore(scope);});});
   effect(()=>{this.staffCandidates();this.owner();untracked(()=>this.reset());});
 }
 reset(){this.proof.set(null);this.reviewed.set(false);}
 private async restore(scope:string){
   try{
     const key='pbc-summary-delegation:'+hash(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope)));
     if(this.scope()!==scope)return;
     const v=sessionStorage.getItem(key);
     if(v){if(v.length>350)throw new Error();this.pending.set(pendingRef(JSON.parse(v),'original summary receipt identity'));}
     this.key=key;this.ready.set(true);
   }catch{if(this.scope()===scope)this.notice.set('Recovery storage is unavailable. No action was submitted.');}
 }
 permit(){
   const r=this.staffCandidates()?.find(m=>m.membershipId===this.recipient());if(!r)return;
   try{
     const summary=delegationSummary(this.summary().trim(),'summary');
     void this.prepare({action:'PERMIT',target:r.membershipId,name:r.name,summary,expiresAt:null,fields:{membershipId:r.membershipId,summary}});
   }catch{this.notice.set('Enter one summary of at most 500 characters.');}
 }
 previewDelegate(x:DelegationOwner['candidates'][number]){
   if(!this.owner()?.canManageDelegations||!this.owner()?.candidates.includes(x)||Date.parse(x.expiresAt)<=Date.now())return;
   void this.prepare({action:'DELEGATE',target:x.permitId,name:x.name,summary:x.summary,expiresAt:x.expiresAt,fields:{userId:x.userId,permitId:x.permitId}});
 }
 previewRevoke(x:DelegationOwner['delegations'][number]){
   if(!this.owner()?.canManageDelegations||!this.owner()?.delegations.includes(x))return;
   void this.prepare({action:'REVOKE',target:x.id,name:x.name,summary:null,expiresAt:x.expiresAt,fields:{}});
 }
 private path(action:DelegationAction,target:string){return this.base()+(action==='REVOKE'?'/'+target+'/revoke':'');}
 private async prepare(input:Reviewed){
   const scope=this.scope(),roster=this.staffCandidates(),owner=this.owner(),rid=crypto.randomUUID();
   if(!scope||!this.ready()||this.busy()||this.pending())return;
   this.reset();this.busy.set(true);this.notice.set('');
   try{
     const r=await this.api.command(this.path(input.action,input.target)+'/preview',{...input.fields,requestId:rid,reviewed:false});
     if(this.scope()!==scope||roster!==this.staffCandidates()||owner!==this.owner())return;
     if(!r.ok||r.value===null||typeof r.value!=='object')throw new Error();
     const p=delegationPreview(r.value,'summary delegation preview'),echo=r.value as Record<string,unknown>;
     if(p.action!==input.action||p.requestId!==rid||echo['pbcRequestId']!==this.requestId()||p.blockers.length||
       !exact(p.fields,input.fields)||(input.expiresAt!==null?echo['expiresAt']!==input.expiresAt:echo['expiresAt']!=null)||
       input.action==='PERMIT'&&(input.target!==this.recipient()||input.summary!==this.summary().trim()))throw new Error();
     this.proof.set({...input,...p,fields:input.fields});
   }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact summary action. Nothing was submitted.');}
   finally{if(this.scope()===scope)this.busy.set(false);}
 }
 private async confirmIdentity(ref:ReturnType<typeof pendingRef>,scope:string,ack?:string|true,p?:Preview){
   const r=await this.api.get(this.base()+'/receipts/'+ref.requestId+'?requestHash='+ref.requestHash,delegationLookup);
   if(this.scope()!==scope)return;
   const x=r.receipt;
   if(!x||x.requestId!==ref.requestId||x.requestHash!==ref.requestHash||x.action!==ref.action||!this.key||
     ref.action==='DELEGATE'&&x.permitId!==ref.target||ref.action==='REVOKE'&&x.delegationId!==ref.target||
     p?.expiresAt&&p.expiresAt!==x.expiresAt||ack!==undefined&&ack!==(x.action==='PERMIT'?x.permitId:x.action==='DELEGATE'?x.delegationId:true))throw new Error();
   sessionStorage.removeItem(this.key);this.pending.set(null);this.recipient.set('');this.summary.set('');
   this.notice.set('Verified the original '+(x.action==='PERMIT'?'summary permit':x.action==='DELEGATE'?'summary access':'revocation')+' receipt.');this.refreshRequested.emit();
 }
 async send(){
   const p=this.proof(),scope=this.scope(),key=this.key;
   if(!p||!scope||!key||!this.ready()||this.pending()||this.busy()||!this.reviewed())return;
   if(p.action==='DELEGATE'&&p.expiresAt&&Date.parse(p.expiresAt)<=Date.now()){this.reset();this.notice.set('The permit expired. Refresh before choosing again.');return;}
   const ref={requestId:p.requestId,requestHash:p.requestHash,action:p.action,target:p.target};
   try{sessionStorage.setItem(key,JSON.stringify(ref));}catch{this.notice.set('Could not retain a recovery reference. Nothing was submitted.');return;}
   this.pending.set(ref);this.reset();this.busy.set(true);
   try{
     const r=await this.api.command(this.path(p.action,p.target),{...p.fields,requestId:p.requestId,reviewed:true,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash});
     if(this.scope()!==scope)return;
     if(!r.ok||p.action==='REVOKE'&&r.value!==true)throw new Error();
     await this.confirmIdentity(ref,scope,p.action==='REVOKE'?true:guid(r.value,'summary access acknowledgement'),p);
   }catch{if(this.scope()===scope)this.notice.set('Outcome unconfirmed. Check the original receipt without resending.');}
   finally{if(this.scope()===scope)this.busy.set(false);}
 }
 async recover(){
   const ref=this.pending(),scope=this.scope();
   if(!ref||!scope||this.busy())return;
   this.busy.set(true);
   try{await this.confirmIdentity(ref,scope);}
   catch{if(this.scope()===scope)this.notice.set('No exact receipt was verified. Do not resend the original action.');}
   finally{if(this.scope()===scope)this.busy.set(false);}
 }
}
