import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { form, FormField, maxLength, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SHARED } from '../../core/ui';
import { SessionService } from '../../core/session';
import { decodeJournalPublication, decodeJournalPublicationLookup, decodeJournalPublicationPreview,
  decodeJournalPublicationReceipt } from './journal-portal-publication-contracts';
type Proof=ReturnType<typeof decodeJournalPublicationPreview>;
type Receipt=ReturnType<typeof decodeJournalPublicationReceipt>;

@Component({
  selector:'audit-journal-portal-publication',
  imports:[FormField,MatButtonModule,...SHARED],
  template:`<section class="panel" aria-labelledby="publish-journal-heading">
    <h2 id="publish-journal-heading">Publish exact draft to one client member</h2>
    <p>Publication disclosures are limited to the proposed journal lines and the displayed source identity.
      Publishing irreversibly seals this exact draft revision. Withdrawing access does not unseal it, undo disclosure,
      or cancel any retained decision. Nothing here posts or applies a journal.</p>
    <button matButton type="button" (click)="workspace.reload()" [disabled]="busy()">Refresh portal publication</button>
    <audit-state [loading]="workspace.loading()" [error]="workspace.error()" label="exact journal publication" />
    @if (workspace.data(); as w) {
      @if (w.publication; as p) {
        <p>Publication <code>{{p.id}}</code>
          {{p.revoked ? '· access withdrawn' : '· available to the selected portal member'}}.</p>
      }
      @if ((w.canPublish || w.canRevoke) && !pending()) {
        <form (submit)="$event.preventDefault();prepare()">
          <fieldset [disabled]="busy()">
            @if (w.canPublish) {
              <label>Exact portal recipient
                <select aria-label="Exact portal recipient" [formField]="fields.membershipId">
                  <option value="">Select a current authorized member</option>
                  @for (m of w.recipients;track m.membershipId) { <option [value]="m.membershipId">{{m.displayLabel}}</option> }
                </select>
              </label>
            }
            <label>Publication rationale
              <textarea aria-label="Publication rationale" rows="3" [formField]="fields.rationale"></textarea>
            </label>
          </fieldset>
          <button matButton type="submit" [disabled]="busy() || !fields().valid()">
            {{w.canPublish ? 'Preview exact portal publication' : 'Preview access withdrawal'}}
          </button>
        </form>
      }
    }
    @if (proof();as p) {
      <section aria-label="Exact reviewed publication">
        <h3>{{p.action==='PUBLISH' ? 'Review sealed draft publication' : 'Review access withdrawal'}}</h3>
        <p>{{p.snapshot.journalNumber}} · revision {{p.journalRevision}} · {{p.snapshot.purpose}} · {{p.snapshot.currency}}</p>
        <p>Recipient {{recipient(p.membershipId)}} · <code>{{p.membershipId}}</code></p>
        <p>{{p.rationale}}</p>
        <p>Source <code>{{p.snapshot.datasetId}}</code> · revision {{p.snapshot.datasetRevision}} · SHA-256 <code>{{p.snapshot.datasetDigest}}</code></p>
        <p>{{p.snapshot.periodStart}} to {{p.snapshot.periodEnd}}</p>
        <table><caption>Exact proposed published lines</caption>
          <thead><tr><th scope="col">Account</th><th scope="col">Debit</th><th scope="col">Credit</th></tr></thead>
          <tbody>@for (line of p.snapshot.lines;track $index) {
            <tr><th scope="row">{{line.accountCode}}</th><td>{{line.debit}}</td><td>{{line.credit}}</td></tr>
          }</tbody>
          <tfoot><tr><th scope="row">Totals</th><td>{{p.snapshot.totalDebit}}</td><td>{{p.snapshot.totalCredit}}</td></tr></tfoot>
        </table>
        <label><input type="checkbox" #publicationReviewed [checked]="reviewed()" [disabled]="busy()" (change)="reviewed.set(publicationReviewed.checked)" />
          I reviewed the exact recipient, revision and effect.</label>
        <button matButton type="button" [disabled]="!reviewed() || busy()" (click)="execute()">
          {{p.action==='PUBLISH' ? 'Publish and seal exact revision' : 'Withdraw portal access'}}
        </button>
      </section>
    }
    @if (pending()) {
      <p>This may already be retained. Check the original request only; do not send it again.</p>
      <button matButton type="button" [disabled]="busy()" (click)="recover()">Check retained publication receipt</button>
    }
    @if (retained();as r) {
      <p>Publication receipt retained · {{r.action==='PUBLISH' ? 'revision sealed' : 'access withdrawn'}} · <code>{{r.publicationId}}</code>.</p>
    }
    <p aria-live="polite">{{message()}}</p>
  </section>`,
})
export class JournalPortalPublication {
  readonly journalId=input.required<string>();
  readonly journalRevision=input.required<number>();
  readonly publicationLock=output<void>();
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  private readonly base=computed(()=>'/api/ui/accounting/journals/'+this.journalId()+'/portal-publication');
  private readonly scope=computed(()=>{
    const a=this.session.current();
    return a?.staff===true ? JSON.stringify([a.userId,a.firmId,a.generation,this.session.invalidation(),this.journalId(),this.journalRevision()]) : null;
  });
  readonly workspace=this.api.resource(()=>this.scope()?this.base():null,(raw,path)=>{
    const v=decodeJournalPublication(raw,path);
    if(v.journalId!==this.journalId()||v.journalRevision!==this.journalRevision()) throw new Error('Wrong publication context');
    return v;
  });
  readonly model=signal({membershipId:'',rationale:''});
  readonly fields=form(this.model,p=>{required(p.rationale);maxLength(p.rationale,1000);});
  readonly proof=signal<Proof|null>(null);
  readonly pending=signal<Proof|null>(null);
  readonly retained=signal<Receipt|null>(null);
  readonly reviewed=signal(false);
  readonly busy=signal(false);
  readonly message=signal('');
  constructor(){
    effect(()=>{
      this.scope();
      untracked(()=>{
        this.model.set({membershipId:'',rationale:''});this.pending.set(null);this.retained.set(null);
        this.busy.set(false);this.message.set('');
      });
    });
    effect(()=>{
      this.model();this.workspace.data();this.scope();
      untracked(()=>{this.proof.set(null);this.reviewed.set(false);});
    });
  }
  recipient(id:string){return this.workspace.data()?.recipients.find(r=>r.membershipId===id)?.displayLabel??'Retained recipient';}

  async prepare(){
    const w=this.workspace.data(),scope=this.scope(),rationale=this.model().rationale.trim();
    if(!w||!scope||!rationale||!this.fields().valid()||(!w.canPublish&&!w.canRevoke)||this.busy()||this.pending()) return;
    const membershipId=w.canPublish?this.model().membershipId:w.publication?.membershipId;
    if(!membershipId||(w.canPublish&&!w.recipients.some(r=>r.membershipId===membershipId))) {
      this.message.set('Select an exact currently eligible recipient.');return;
    }
    const action=w.canPublish?'PUBLISH':'REVOKE';
    const requestId=crypto.randomUUID(),model=this.model();
    this.proof.set(null);this.reviewed.set(false);this.busy.set(true);this.message.set('');
    try {
      const r=await this.api.command(this.base()+'/preview',{action,membershipId,requestId,expectedRevision:w.journalRevision,rationale,reviewed:false});
      if(this.scope()!==scope||this.workspace.data()!==w||this.model()!==model) return;
      if(!r.ok){this.message.set(r.message);return;}
      const p=decodeJournalPublicationPreview(r.value,'publication preview');
      if(p.action!==action||p.membershipId!==membershipId||p.requestId!==requestId||p.rationale!==rationale||
        p.journalId!==w.journalId||p.journalRevision!==w.journalRevision||p.snapshot.journalId!==w.journalId||
        p.snapshot.revision!==w.journalRevision) throw new Error();
      this.proof.set(p);
    }catch{if(this.scope()===scope) this.message.set('The exact reviewed publication could not be verified.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  private matches(p:Proof,r:Receipt){
    return r.action===p.action&&r.requestId===p.requestId&&r.requestHash===p.requestHash&&r.journalId===p.journalId&&
      r.journalRevision===p.journalRevision&&r.membershipId===p.membershipId;
  }
  private committed(r:Receipt){
    this.retained.set(r);this.pending.set(null);this.message.set('Verified the retained publication action.');this.workspace.reload();
  }
  async execute(){
    const p=this.proof(),scope=this.scope();
    if(!p||!scope||this.pending()||this.busy()||!this.reviewed()) return;
    this.proof.set(null);this.reviewed.set(false);this.pending.set(p);this.busy.set(true);this.message.set('');this.publicationLock.emit();
    try {
      const r=await this.api.command(this.base(),{action:p.action,requestId:p.requestId,membershipId:p.membershipId,
        expectedRevision:p.journalRevision,rationale:p.rationale,reviewed:true,reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash});
      if(this.scope()!==scope)return;
      if(!r.ok){
        if(!r.unknown&&r.code!=='idempotency.conflict'){this.pending.set(null);this.workspace.reload();}
        this.message.set(r.message);return;
      }
      const ack=decodeJournalPublicationReceipt(r.value,'publication receipt');
      if(!this.matches(p,ack)) throw new Error();
      this.committed(ack);
    }catch{if(this.scope()===scope)this.message.set('Outcome unconfirmed. Look up the original receipt.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
  async recover(){
    const p=this.pending(),scope=this.scope();
    if(!p||!scope||this.busy())return;
    this.busy.set(true);
    try {
      const lookup=await this.api.get(this.base()+'/receipts/'+p.requestId+'?requestHash='+p.requestHash,decodeJournalPublicationLookup);
      if(this.scope()!==scope)return;
      if(!lookup.found||!lookup.receipt||!this.matches(p,lookup.receipt)) {
        this.message.set('No matching receipt verified. Do not send the original request again.');return;
      }
      this.committed(lookup.receipt);
    }catch{if(this.scope()===scope)this.message.set('Receipt unavailable. Do not resend.');}
    finally{if(this.scope()===scope)this.busy.set(false);}
  }
}
