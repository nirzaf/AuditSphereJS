import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Api, routeGuid } from '../../core/api';
import { SessionService } from '../../core/session';
import {
  nativeBookedDetail, nativeBookedLookup, nativeBookedPage, nativeBookedPreview, nativeBookedReceipt, nativeBookedState,
  sameBookedCandidate,
} from './native-booked-source-contracts';

type Candidate = ReturnType<typeof nativeBookedPreview>['candidate'];
type StateCandidate = ReturnType<typeof nativeBookedState>['candidates'][number];
type Option = ReturnType<typeof nativeBookedDetail>;
type Proof = ReturnType<typeof nativeBookedPreview>;
type Receipt = ReturnType<typeof nativeBookedReceipt>;
type Reviewed = { owner:string; actorId:string; actorEpoch:string; proof:Proof };
@Component({
  selector:'audit-native-bank-booked-source',imports:[FormsModule],
  template:`
    <main class="workspace">
      <h1>{{ approval ? 'Approve a booked amount source' : 'Inspect a booked amount source' }}</h1>
      <p>This narrow source is available only where the recorded opening is zero and both closing controls agree with
        the accepted ledger and trial balance. The opening balance and the statement’s external origin are not verified.</p>
      <p>This records or shows a booked amount source only. It cannot create a confirmation, verify a bank balance, send anything or enable dispatch.</p>
      @if (approval) {
        @if (reviewerState.loading()) { <p role="status">Checking current independent approval scope…</p> }
        @if (reviewerState.error()) { <p role="alert">{{ reviewerState.error() }}</p> }
        @if (reviewerState.data(); as root) {
          @if (!root.candidates.length) { <p>No current eligible candidate is visible in this approval scope.</p> }
          <ul aria-label="Eligible booked-amount source approvals">
            @for (c of root.candidates; track c.reconciliationId) {
              <li [attr.data-reconciliation-id]="c.reconciliationId">
                <p>Closing comparison on {{ c.sourceAsOfDate }}</p>
                @if (root.canApprove && c.canApprove) {
                  <label>Independent booked-source approval reason
                    <textarea maxlength="2000" [disabled]="locked()" [ngModel]="reason(c.reconciliationId)"
                      (ngModelChange)="setReason(c.reconciliationId,$event)"></textarea>
                  </label>
                  <button type="button" [disabled]="locked() || !reason(c.reconciliationId).trim()" (click)="prepare(c)">Preview booked-source approval</button>
                } @else { <p>This source already has a retained approval.</p> }
              </li>
            }
          </ul>
        }
        @if (preview(); as p) {
          <section aria-label="Exact booked-amount approval preview">
            <h2>Review the exact booked amount</h2>
            <p>As of {{ p.proof.candidate.sourceAsOfDate }} · {{ p.proof.candidate.bookedAmount }} {{ p.proof.candidate.currency }}</p>
            <p>{{ p.proof.reason }}</p>
            <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)">
              I reviewed this exact booked amount and understand that it is not bank verification.</label>
            <button type="button" [disabled]="busy() || !assent()" (click)="commit()">Approve booked amount source</button>
            <button type="button" [disabled]="busy()" (click)="cancel()">Cancel preview</button>
          </section>
        }
        @if (pending()) {
          <p role="alert">Do not approve again. Check only the original actor receipt.</p>
          <button type="button" [disabled]="busy()" (click)="recover()">Check original booked-source receipt</button>
        }
      } @else {
        @if (reviewerState.loading()) { <p role="status">Checking current booked-source read scope…</p> }
        @if (reviewerState.error()) { <p role="alert">{{ reviewerState.error() }}</p> }
        @if (reviewerState.data()?.canRead) {
          <button type="button" [disabled]="list.loading()" (click)="openList()">Load approved booked sources</button>
        }
        @if (list.loading()) { <p role="status">Checking current booked sources…</p> }
        @if (list.error()) { <p role="alert">{{ list.error() }}</p> }
        @if (list.data(); as p) {
          <section aria-label="Current approved booked source candidates">
            <h2>Scoped source candidates</h2>
            @if (!p.sources.length) { <p>No eligible booked source is visible in this checked scope.</p> }
            <ul>
              @for (s of p.sources; track s.reconciliationId) {
                <li [attr.data-reconciliation-id]="s.reconciliationId">
                  @if (s.eligible) {
                    <button type="button" (click)="choose(s)">Inspect booked amount for {{ s.sourceAsOfDate }}</button>
                  } @else { <p>Booked source {{ s.sourceAsOfDate }} is unavailable or stale. Refresh to recheck scope.</p> }
                </li>
              }
            </ul>
            @if (p.page>0) { <button type="button" (click)="loadPage(p.page-1)">Previous candidates</button> }
            @if ((p.page+1)*p.pageSize<p.total) { <button type="button" (click)="loadPage(p.page+1)">Next candidates</button> }
          </section>
        }
        @if (detail.loading()) { <p role="status">Revalidating this exact booked source…</p> }
        @if (detail.error()) { <p role="alert">{{detail.error()}}</p> }
        @if (detail.data(); as row) {
          <section aria-label="Exact booked amount">
            @if (row.eligible) {
              <h2>Booked amount</h2>
              <p>{{ row.bookedAmount }} {{ row.currency }} · as of {{ row.sourceAsOfDate }}</p>
            } @else {
              <p role="status">This booked source is no longer current. No amount is shown.</p>
            }
            <button type="button" (click)="closeDetail()">Close booked amount</button>
          </section>
        }
      }
      @if (notice()) { <p role="status">{{ notice() }}</p> }
    </main>
  `,
  styles:`.workspace{max-width:68rem;margin:auto;padding:1.25rem}section{margin-block:1rem}
    label{display:block;margin:.5rem}button{margin:.35rem}li{margin:.6rem 0}`,
})
export class NativeBankBookedSource {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  protected readonly approval=inject(ActivatedRoute).snapshot.data['nativeBookedPurpose']==='APPROVE';
  private readonly id=routeGuid();
  private readonly root=computed(()=>this.id() ? `/api/ui/engagements/${this.id()}` : null);
  private readonly scopedBase=computed(()=>{const root=this.root(); return root?root+'/native-bank-source-approvals':null;});
  private readonly approvalBase=computed(()=>this.approval?this.scopedBase():null);
  private readonly sourceBase=computed(()=>!this.approval&&this.root()?this.root()+'/confirmations/bank-sources':null);
  protected readonly reviewerState=this.api.resource(this.scopedBase,(raw,p)=>{
    const w=nativeBookedState(raw,p);
    if(w.engagementId!==this.id()) throw new Error('Scope changed.');
    return w;
  },this.approval?'Current independent booked-source approval authority is required.':'Current booked-source read authority is required.');
  private readonly requested=signal<{owner:string;page:number}|null>(null);
  private readonly chosen=signal<{owner:string;candidate:Candidate}|null>(null);
  protected readonly list=this.api.resource(()=>{
    const x=this.requested(), base=this.sourceBase();
    return x&&x.owner===this.owner()&&base&&this.reviewerState.data()?.canRead ? `${base}?page=${x.page}&pageSize=5` : null;
  }, (raw,p)=>{
    const v=nativeBookedPage(raw,p);
    if(v.engagementId!==this.id()||v.page!==this.requested()?.page) throw new Error('Unexpected source list.');
    return v;
  },'Included in this page only for an authorized current confirmation preparer.');
  protected readonly detail=this.api.resource(()=>{
    const x=this.chosen(),base=this.sourceBase();
    return x&&x.owner===this.owner()&&base&&this.reviewerState.data()?.canRead ? `${base}/${x.candidate.reconciliationId}` : null;
  },(raw,p)=>{
    const d=nativeBookedDetail(raw,p), expected=this.chosen()?.candidate;
    if(!expected||d.reconciliationId!==expected.reconciliationId||
      d.eligible&&!sameBookedCandidate(expected,d)) throw new Error('The booked source changed. Reload its scoped list.');
    return d;
  },'This exact booked source is no longer available to you.');
  protected readonly reasons=signal<Record<string,string>>({});
  protected readonly notice=signal('');
  protected readonly busy=signal(false);
  protected readonly assent=signal(false);
  private readonly shown=signal<Reviewed|null>(null);
  private readonly unresolved=signal<Reviewed|null>(null);
  protected readonly preview=computed(()=>this.shown()?.owner===this.owner()?this.shown():null);
  protected readonly pending=computed(()=>this.unresolved()?.owner===this.owner()?this.unresolved():null);
  protected readonly locked=computed(()=>this.busy()||!!this.preview()||!!this.pending());
  private owner() { const a=this.session.staffScopeKey(), e=this.id(); return a&&e?a+'/'+e:null; }
  protected reason(id:string) { return this.reasons()[id]??''; }
  protected setReason(id:string,text:string) { this.reasons.update(x=>({...x,[id]:text})); }
  protected cancel() { if(!this.busy()){this.shown.set(null); this.assent.set(false);} }
  protected openList() {
    const current=this.requested(), same=current?.owner===this.owner()&&current?.page===0;
    this.loadPage(0); if(same) this.list.reload();
  }
  protected loadPage(page:number) {
    const owner=this.owner();
    if(!owner||this.approval||!this.reviewerState.data()?.canRead||!Number.isSafeInteger(page)||page<0) return;
    this.chosen.set(null); this.requested.set({owner,page});
  }
  protected choose(c:Option) {
    const owner=this.owner(), current=this.list.data()?.sources.find(x=>x.reconciliationId===c.reconciliationId);
    if(!owner||this.approval||!this.reviewerState.data()?.canRead||current!==c||!c.eligible||c.bookedAmount===null||!c.snapshotSha256) return;
    const previous=this.chosen();
    this.chosen.set({owner,candidate:{reconciliationId:c.reconciliationId,sourceAsOfDate:c.sourceAsOfDate,entityIdentifier:c.entityIdentifier,
      currency:c.currency,bookedAmount:c.bookedAmount,snapshotSha256:c.snapshotSha256,ledgerScheduleId:c.ledgerScheduleId,
      statementScheduleId:c.statementScheduleId,inputGeneration:c.inputGeneration}});
    if(previous?.owner===owner&&previous.candidate.reconciliationId===c.reconciliationId)this.detail.reload();
  }
  protected closeDetail() { this.chosen.set(null); }
  protected async prepare(c:StateCandidate) {
    const owner=this.owner(), actor=this.session.current(), base=this.approvalBase(), ws=this.reviewerState.data();
    const reason=this.reason(c.reconciliationId).trim();
    if(!owner||!base||!actor?.staff||!ws?.canApprove||!c.canApprove||!ws.candidates.includes(c)||!reason||reason.length>2000||this.locked()) return;
    const body={requestId:crypto.randomUUID(),reconciliationId:c.reconciliationId,reason};
    this.busy.set(true); this.notice.set('');
    try {
      const out=await this.api.command(base+'/preview',body);
      if(owner!==this.owner())return;
      if(!out.ok){this.notice.set(out.message);return;}
      const p=nativeBookedPreview(out.value,'booked source approval');
      if(p.engagementId!==this.id()||p.requestId!==body.requestId||p.reconciliationId!==body.reconciliationId||
         p.reason!==reason||!sameBookedCandidate(c,{...p.candidate,eligible:true,blocker:null}))
        throw new Error('Wrong booked source approval proof.');
      this.shown.set({owner,actorId:actor.userId,actorEpoch:actor.generation,proof:p}); this.assent.set(false);
    } catch { if(owner===this.owner())this.notice.set('The exact current booked-source preview could not be verified.'); }
    finally { this.busy.set(false); }
  }
  protected async commit() {
    const item=this.preview(),base=this.approvalBase();
    if(!item||!base||!this.assent()||this.busy()||this.pending())return;
    const p=item.proof, ws=this.reviewerState.data();
    if(!ws?.canApprove||!ws.candidates.some(c=>c.canApprove&&sameBookedCandidate(c,{...p.candidate,eligible:true,blocker:null})))return;
    this.busy.set(true); this.shown.set(null); this.assent.set(false); this.unresolved.set(item);
    try {
      const out=await this.api.command(base+'/actions',{requestId:p.requestId,reconciliationId:p.reconciliationId,reason:p.reason,
        reviewBasis:p.reviewBasis,expectedRequestHash:p.requestHash,reviewed:true});
      if(item.owner!==this.owner())return;
      if(!out.ok){
        this.notice.set(out.unknown?'The response was lost. Check the original booked-source receipt.':out.message);
        if(!out.unknown&&out.code!=='idempotency.conflict')this.unresolved.set(null);
        return;
      }
      this.verify(item,nativeBookedReceipt(out.value,'booked source receipt'));
    }catch{if(item.owner===this.owner())this.notice.set('The outcome is uncertain. Check the original booked-source receipt.');}
    finally{this.busy.set(false);}
  }
  protected async recover() {
    const item=this.pending(), base=this.approvalBase();
    if(!item||!base||this.busy())return;
    const p=item.proof; this.busy.set(true);
    try {
      const found=await this.api.get(`${base}/receipts/${p.requestId}?requestHash=${p.requestHash}`,nativeBookedLookup);
      if(item.owner!==this.owner())return;
      if(!found.found||!found.receipt)throw new Error('Current actor receipt not found.');
      this.verify(item,found.receipt);
    }catch{if(item.owner===this.owner())this.notice.set('The original receipt is not verified. Do not approve again.');}
    finally{this.busy.set(false);}
  }
  private verify(item:Reviewed,r:Receipt) {
    const p=item.proof;
    if(r.actorUserId!==item.actorId||r.actorEpoch!==item.actorEpoch||r.engagementId!==p.engagementId||
      r.requestId!==p.requestId||r.requestHash!==p.requestHash||r.reviewBasis!==p.reviewBasis||r.reconciliationId!==p.reconciliationId)
      throw new Error('Wrong exact actor receipt.');
    this.unresolved.set(null); this.notice.set('Verified the original booked-source approval receipt.');
    this.reviewerState.reload();
  }
}
