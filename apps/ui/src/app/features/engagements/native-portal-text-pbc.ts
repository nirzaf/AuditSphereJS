import { Component,computed,effect,inject,signal,untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { form,FormField,maxLength,required } from '@angular/forms/signals';
import { Api,routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { TabDrafts,pendingRequestReference,type PendingRequestReference } from '../../core/tab-drafts';
import { guid } from '../../core/decode';
import { PbcSummaryDelegation } from '../portal/pbc-summary-delegation';
import { StaffLocalPbcPdf } from './staff-local-pbc-pdf';
import { assertDistinct,proposalFields,staffPbcInbox,staffPbcPreview,staffPbcLookup,textFields,type StaffPbcAction } from './portal-text-pbc-contracts';

type Workspace=ReturnType<typeof staffPbcInbox>;
type Input=Record<string,string|null>;
type Preview={ action:StaffPbcAction;target:string|null;fields:Input;requestId:string;requestHash:string;reviewBasis:string;label:string };
type Receipt=NonNullable<ReturnType<typeof staffPbcLookup>['receipt']>;
const canonical=(input:Input)=>JSON.stringify(Object.entries(input).sort(([a],[b])=>a.localeCompare(b)));
const empty=()=>({description:'',membershipId:'',reviewerId:'',dueDate:''});
@Component({
  imports:[RouterLink,FormField,MatButtonModule,StaffLocalPbcPdf,PbcSummaryDelegation,...SHARED],
  template:`
    <a [routerLink]="['/app/engagements',id(),'audit-plan']">Back to Audit Plan</a>
    <audit-page-header title="Client portal text requests" description="Request text is only visible in app to the exact authorized client recipient once the assigned independent reviewer publishes it. A notification can be recorded in the queue, but dispatch is off. No email or evidence acceptance happens here. Any separate summary permit is limited and does not grant access by itself. Exact local PDF staging, where enabled, is separate from transfer." />
    <button matButton type="button" (click)="load.reload()" [disabled]="busy()">Refresh portal text requests</button>
    <audit-state [loading]="load.loading()" [error]="load.error()" label="current engagement portal text requests" />
    @if(load.data();as w){
      @if(w.canPropose&&!pending()){
        <section class="panel" aria-label="Propose exact portal text request">
          <h2>Propose a request for independent review</h2>
          <form (submit)="$event.preventDefault();propose(w)">
            <fieldset [disabled]="busy()">
              <label>Request description<textarea aria-label="Request description" rows="3" [formField]="fields.description"></textarea></label>
              <label>Exact client recipient<select aria-label="Exact client recipient" [formField]="fields.membershipId"><option value="">Select one client member</option>
                @for(a of w.clientOwners;track a.membershipId){<option [value]="a.membershipId">{{a.name}}</option>}
              </select></label>
              <label>Assigned independent reviewer<select aria-label="Assigned independent reviewer" [formField]="fields.reviewerId"><option value="">Select one staff reviewer</option>
                @for(a of w.reviewers;track a.id){<option [value]="a.id">{{a.name}}</option>}
              </select></label>
              <label>Requested date<input type="date" aria-label="Requested date" [formField]="fields.dueDate" /></label>
            </fieldset>
            <button matButton type="submit" [disabled]="busy()||!ready()||!fields().valid()">Preview staff proposal</button>
          </form>
        </section>
      }
      <section class="panel" aria-label="Staff proposals not visible to clients">
        <h2>Staff proposals</h2>
        @for(p of w.proposals;track p.id){
          <article [attr.data-proposal-id]="p.id"><h3>{{p.description}}</h3><p>Due {{p.dueDate}} · one recipient {{recipientName(w,p.membershipId)}}.</p>
            @if(w.canPublish&&p.canPublish&&!pending()){
              <button matButton type="button" [disabled]="busy()||!ready()" (click)="publish(w,p)">Preview independent portal publication</button>
            }
          </article>
        }@empty{<p>No eligible staff proposals on this page.</p>}
      </section>
      <section class="panel" aria-label="Published portal text requests">
        <h2>Published portal text requests</h2>
        @for(r of w.requests;track r.id){
          <article [attr.data-request-id]="r.id"><h3>{{r.objective}}</h3>
            <p>Due {{r.dueDate}} · visible to the authorized client in the portal · notification queued, dispatch off.</p>
            @for(event of r.timeline;track event.id){<p><time [dateTime]="event.at">{{event.at}}</time> · {{event.speaker==='staff'?'Audit team':'Client'}}: {{event.body}}</p>}
            @if(r.nativeLocalPbcPdfAvailable && r.attachmentsAvailable) {
              <audit-staff-local-pbc-pdf [requestId]="r.id" [upload]="r.localPdfUpload" (refreshRequested)="load.reload()" />
            }
            @if(r.canPermitTextDelegation){
              <audit-pbc-summary-delegation [requestId]="r.id" [staffCandidates]="w.clientOwners" (refreshRequested)="load.reload()" />
            }
            @if(r.canRequestMore&&!pending()){
              @if(selected()===r.id){
                <label>Follow-up text<textarea aria-label="Follow-up text" rows="3" #more [value]="followUp()" [disabled]="busy()" (input)="followUp.set(more.value)"></textarea></label>
                <button matButton type="button" [disabled]="busy()||!ready()||!followUp().trim()" (click)="moreFiles(r)">Preview portal follow-up</button>
              }@else{
                <button matButton type="button" [disabled]="busy()||!ready()" (click)="selected.set(r.id);followUp.set('')">Prepare portal follow-up</button>
              }
            }
          </article>
        }@empty{<p>No current portal text requests on this page.</p>}
      </section>
    }
    @if(proof();as p){
      <section class="panel" aria-label="Exact reviewed portal text action">
        <h2>{{p.label}}</h2><p>{{p.fields['description']||p.fields['body']}}</p>
        @if(p.fields['membershipId'];as membership){<p>Exact recipient: {{recipientName(load.data(),membership)}} · <code>{{membership}}</code></p>}
        @if(p.fields['dueDate']){<p>Requested date: {{p.fields['dueDate']}} · assigned reviewer <code>{{p.fields['reviewerId']}}</code></p>}
        @if(p.target){<p>Exact request <code>{{p.target}}</code> · conversation revision {{p.fields['expectedConversationRevision']}}</p>}
        <p>{{p.action==='PROPOSE'?'This proposal stays internal pending independent review.':'Only the exact authorized client sees this in app. Notification dispatch stays off.'}}</p>
        <label><input type="checkbox" #assent [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(assent.checked)" />
          I reviewed the exact text, scope and effect.</label>
        <button matButton type="button" [disabled]="busy()||!reviewed()" (click)="send()">
          {{p.action==='PROPOSE'?'Record reviewed proposal':p.action==='PUBLISH'?'Publish reviewed portal request':'Publish reviewed follow-up'}}</button>
      </section>
    }
    @if(pending()){
      <p role="status">Do not send another action until the original receipt is verified.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Check retained staff request receipt</button>
    }
    @if(retained();as r){<p>Verified staff {{r.action==='PROPOSE'?'proposal':'portal publication'}} receipt. @if(r.notificationState){Notification queued; dispatch off.}</p>}
    <p aria-live="polite">{{notice()}}</p>`,
})
export class StaffPortalTextPbc {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  private readonly drafts=inject(TabDrafts);
  readonly id=routeGuid();
  private readonly root=computed(()=>'/api/ui/engagements/'+this.id());
  private readonly scope=computed(()=>{
    const a=this.session.current();
    return this.id()&&a?.staff?JSON.stringify([a.firmId,a.userId,a.generation,this.session.invalidation(),this.id()]):null;
  });
  readonly load=this.api.resource(()=>this.scope()?this.root()+'/pbc':null,(raw,path)=>{
    const w=staffPbcInbox(raw,path);
    if(w.engagementId!==this.id()||w.periodStart>w.periodEnd)throw new Error('Wrong engagement workspace');
    assertDistinct(w.clientOwners.map(i=>i.membershipId),'portal membership');
    assertDistinct(w.reviewers.map(i=>i.id),'reviewer');
    assertDistinct(w.proposals.map(i=>i.id),'proposal');
    assertDistinct(w.requests.map(i=>i.id),'request');
    if(w.requests.some(x=>x.nativeLocalPbcPdfAvailable!==x.attachmentsAvailable||!x.nativeLocalPbcPdfAvailable&&!!x.localPdfUpload||
      x.localPdfUpload&&x.localPdfUpload.pbcRequestId!==x.id))throw new Error('Wrong exact local reviewer upload');
    return w;
  });
  readonly model=signal(empty());
  readonly fields=form(this.model,p=>{required(p.description);maxLength(p.description,2000);required(p.membershipId);required(p.reviewerId);required(p.dueDate);});
  readonly selected=signal<string|null>(null);
  readonly followUp=signal('');
  readonly ready=signal(false);
  readonly busy=signal(false);
  readonly proof=signal<Preview|null>(null);
  readonly reviewed=signal(false);
  readonly pending=signal<PendingRequestReference|null>(null);
  readonly retained=signal<Receipt|null>(null);
  readonly notice=signal('');
  private sent:Preview|null=null;
  private checkpoint(baseRevision:string){return {entity:'native-shared-pbc/'+this.id(),baseRevision};}
  constructor(){
    effect(()=>{
      const scope=this.scope();
      untracked(()=>{this.ready.set(false);this.busy.set(false);this.pending.set(null);this.retained.set(null);this.sent=null;
        this.model.set(empty());this.followUp.set('');this.selected.set(null);this.notice.set('');
        if(scope)void this.restore(scope);
      });
    });
    effect(()=>{this.scope();this.load.data();this.model();this.selected();this.followUp();
      untracked(()=>{this.proof.set(null);this.reviewed.set(false);});});
  }
  private async restore(scope:string){
    try{
      const h=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('staff-portal-text-pbc-checkpoint:'+scope));
      const digest=Array.from(new Uint8Array(h),x=>x.toString(16).padStart(2,'0')).join('');
      if(this.scope()!==scope)return;
      const saved=this.drafts.readPendingRequest(this.checkpoint(digest));
      if(saved.state==='unavailable'){this.notice.set('Pending receipt state unavailable; nothing was sent.');return;}
      if(saved.state==='ready')this.pending.set(saved.draft.value);
      this.ready.set(true);
    }catch{if(this.scope()===scope)this.notice.set('Pending receipt state unavailable; nothing was sent.');}
  }
  recipientName(w:Workspace|null,membershipId:string){return w?.clientOwners.find(r=>r.membershipId===membershipId)?.name??'Retained recipient';}
  private path(action:StaffPbcAction,target:string|null,preview:boolean){
    if(action==='MORE_FILES')return '/api/ui/pbc-requests/'+target+'/more-files'+(preview?'/preview':'');
    return this.root()+(action==='PROPOSE'?'/native-shared-pbc-proposals'+(preview?'/preview':''):preview?'/native-shared-pbc-publication/preview':'/pbc');
  }
  propose(w:Workspace){
    const m=this.model(),recipient=w.clientOwners.find(u=>u.membershipId===m.membershipId);
    if(!w.canPropose||!this.fields().valid()||!m.description.trim()||!/^\d{4}-\d{2}-\d{2}$/.test(m.dueDate)||!recipient||!w.reviewers.some(r=>r.id===m.reviewerId)||m.reviewerId===this.session.current()?.userId)return;
    const input=proposalFields({description:m.description.trim(),clientOwnerId:recipient.id,membershipId:recipient.membershipId,reviewerId:m.reviewerId,
      requestedFormat:null,dueDate:m.dueDate},'proposal form');
    void this.prepare('PROPOSE',null,input,'Review exact staff proposal',()=>this.model()===m&&this.load.data()===w);
  }
  publish(w:Workspace,p:Workspace['proposals'][number]){
    const actor=this.session.current();
    if(!actor||!w.canPublish||!p.canPublish||p.reviewerId!==actor.userId||p.proposerId===actor.userId)return;
    const input={...proposalFields(p,'retained proposal'),proposalId:p.id};
    void this.prepare('PUBLISH',null,input,'Review exact publication to one client',()=>this.load.data()===w);
  }
  moreFiles(r:Workspace['requests'][number]){
    const message=this.followUp().trim();
    if(this.selected()!==r.id||!r.canRequestMore||!message||message.length>4000)return;
    const input={body:message,expectedConversationRevision:r.conversationRevision};
    void this.prepare('MORE_FILES',r.id,input,'Review exact in-app follow-up',()=>this.selected()===r.id&&this.followUp().trim()===message);
  }
  private async prepare(action:StaffPbcAction,target:string|null,fields:Input,label:string,live:()=>boolean){
    const scope=this.scope(),w=this.load.data(),requestId=crypto.randomUUID();
    if(!scope||!w||!this.ready()||this.busy()||this.pending())return;
    this.proof.set(null);this.reviewed.set(false);this.busy.set(true);this.notice.set('');
    try{
      const result=await this.api.command(this.path(action,target,true),{...fields,requestId,reviewed:false});
      if(this.scope()!==scope||this.load.data()!==w||!live())return;
      if(!result.ok){this.notice.set(result.message);return;}
      const p=staffPbcPreview(result.value,'exact staff preview');
      const echo=action==='MORE_FILES'?textFields(p.fields,'follow-up fields'):proposalFields(p.fields,'proposal fields');
      const exact:Input=action==='PUBLISH'?{...echo,proposalId:guid((p.fields as Record<string,unknown>)['proposalId'],'proposal identity')}:echo;
      if(p.action!==action||p.requestId!==requestId||p.blockers.length||canonical(exact)!==canonical(fields))throw new Error();
      this.proof.set({action,target,fields,requestId,requestHash:p.requestHash,reviewBasis:p.reviewBasis,label});
    }catch{if(this.scope()===scope)this.notice.set('Could not verify the exact reviewed action.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  private matches(receipt:Receipt,pending:PendingRequestReference){
    const p=this.sent;
    if(receipt.requestId!==pending.requestId||receipt.requestHash!==pending.requestHash||p&&p.action!==receipt.action)return false;
    if(receipt.action==='PROPOSE')return !!receipt.proposalId&&receipt.pbcRequestId===null&&receipt.notificationState===null;
    if(receipt.notificationState!=='QUEUED_DISPATCH_DISABLED'||!receipt.pbcRequestId)return false;
    if(receipt.action==='PUBLISH')return !!receipt.proposalId&&(!p||receipt.proposalId===p.fields['proposalId']);
    return !!receipt.communicationId&&!!receipt.conversationRevision&&(!p||receipt.pbcRequestId===p.target&&
      BigInt(receipt.conversationRevision)===BigInt(p.fields['expectedConversationRevision']!)+1n);
  }
  private async exactReceipt(pending:PendingRequestReference,scope:string,ack?:string|true){
    const r=await this.api.get(this.root()+'/native-shared-pbc-receipts/'+pending.requestId+'?requestHash='+pending.requestHash,staffPbcLookup);
    if(this.scope()!==scope)return;
    if(!r.found||!r.receipt||!this.matches(r.receipt,pending))throw new Error();
    if(ack!==undefined&&ack!==(r.receipt.action==='PROPOSE'?r.receipt.proposalId:r.receipt.action==='PUBLISH'?r.receipt.pbcRequestId:true))throw new Error();
    if(!this.drafts.clear(this.checkpoint(r.receipt.requestHash).entity))throw new Error();
    this.retained.set(r.receipt);this.sent=null;this.pending.set(null);this.model.set(empty());this.followUp.set('');this.selected.set(null);
    this.notice.set('Verified the original actor-owned receipt.');this.load.reload();
  }
  async send(){
    const p=this.proof(),scope=this.scope();
    if(!p||!scope||!this.ready()||this.busy()||this.pending()||!this.reviewed())return;
    const pending={requestId:p.requestId,requestHash:p.requestHash};
    if(!this.drafts.save(this.checkpoint(p.reviewBasis),pending,pendingRequestReference,true)){
      this.notice.set('Could not retain a recoverable request reference; nothing was sent.');return;
    }
    this.pending.set(pending);this.sent=p;this.proof.set(null);this.reviewed.set(false);this.busy.set(true);
    try{
      const result=await this.api.command(this.path(p.action,p.target,false),{...p.fields,requestId:p.requestId,reviewed:true,
        reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash});
      if(this.scope()!==scope)return;
      if(!result.ok){this.notice.set(result.message+' Check the original receipt without resending.');return;}
      const ack=p.action==='MORE_FILES'?result.value===true?true:undefined:guid(result.value,'staff source acknowledgement');
      if(ack===undefined)throw new Error();
      await this.exactReceipt(pending,scope,ack);
    }catch{if(this.scope()===scope)this.notice.set('Outcome unconfirmed. Check the original receipt without resending.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  async recover(){
    const p=this.pending(),scope=this.scope();
    if(!p||!scope||this.busy())return;
    this.busy.set(true);
    try{await this.exactReceipt(p,scope);}
    catch{if(this.scope()===scope)this.notice.set('No matching receipt could be verified. Do not resend.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
}
