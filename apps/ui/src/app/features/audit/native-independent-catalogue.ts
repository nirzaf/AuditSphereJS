import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import {
  decodeIndependentLibrary, decodeIndependentLookup, decodeIndependentOutcome, decodeIndependentSection,
  independentVersion, type IndependentPolicy, type IndependentVersion,
} from './native-independent-catalogue-contracts';

const root='/api/ui/audit/library';
type View=ReturnType<typeof decodeIndependentLibrary>;
type Group=View['sections'][number];
type Decision={owner:string;actorId:string;actorEpoch:string;policy:IndependentPolicy;version:string;
  prepare:boolean;target:IndependentVersion|null;reviewReference:string|null;commandId:string};
type Choice={owner:string;policy:IndependentPolicy;versionId:string;section:Group;search:string;page:number};
type Readback=ReturnType<typeof decodeIndependentOutcome>;
const samePolicy=(a:IndependentPolicy,b:IndependentPolicy)=>JSON.stringify(a)===JSON.stringify(b);

@Component({
  selector:'audit-native-independent-catalogue',imports:[FormsModule],
  template:`
    <main class="workspace">
      <h1>Independent controlled catalogue</h1>
      <p>This library contains only the deployment-pinned, independently authorized catalogue. It is not the original
        audit programme catalogue and does not establish template coverage, engagement adoption, or audit readiness.</p>
      @if (library.loading()) { <p role="status">Checking the configured catalogue and your current authority…</p> }
      @if (library.error()) { <p role="alert">{{library.error()}} The original catalogue is not loaded by this view.</p> }
      <button type="button" [disabled]="library.loading()||busy()" (click)="refresh()">Refresh independent catalogue</button>
      @if (library.data(); as view) {
        <section aria-label="Exact deployment catalogue policy">
          <h2>Verified deployment pin</h2>
          <dl>
            <dt>Policy reference</dt><dd>{{view.policy.reference}}</dd>
            <dt>Programme code</dt><dd>{{view.policy.programCode}}</dd>
            <dt>Source SHA-256</dt><dd><code>{{view.policy.sourceHash}}</code></dd>
            <dt>Content SHA-256</dt><dd><code>{{view.policy.contentDigest}}</code></dd>
            <dt>Effective from</dt><dd>{{view.policy.effectiveFrom}}</dd>
            <dt>Valid until</dt><dd>{{view.policy.validUntil}}</dd>
          </dl>
        </section>
        @if (view.canPrepare) {
          <fieldset [disabled]="locked()">
            <legend>Prepare an immutable independent draft</legend>
            <label>New independent version <input type="text" maxlength="100" [ngModel]="newVersion()" (ngModelChange)="newVersion.set($event)"></label>
            <button type="button" [disabled]="!validVersion()" (click)="assessPreparation()">Review draft preparation</button>
          </fieldset>
        }
        @if (!view.versions.length) { <p>No retained version exists for this authorized policy yet.</p> }
        @if (view.versions.length) {
          <label>Retained independent version
            <select [ngModel]="view.selectedVersion?.version??''" (ngModelChange)="chooseVersion($event)" [disabled]="locked()">
              @for (v of view.versions; track v.programVersionId) {<option [value]="v.version">{{v.version}} · {{v.status}}</option>}
            </select>
          </label>
        }
        @if (view.selectedVersion; as v) {
          <section aria-label="Exact independent catalogue version">
            <h2>{{v.version}} · {{v.status === 'PUBLISHED' ? 'Published' : 'Draft'}}</h2>
            <p>{{v.procedureCount}} independently authored procedure entries in {{v.sectionCount}} sections.</p>
            @if (v.status==='PUBLISHED') {<p>Independent publication reference: {{v.publicationReviewReference}}.</p>}
            @if (view.canPublishSelected && canIndependentlyPublish(v)) {
              <fieldset [disabled]="locked()">
                <legend>Independent publication</legend>
                <label>Independent publication review reference
                  <input type="text" maxlength="200" [ngModel]="publicationReference()" (ngModelChange)="publicationReference.set($event)">
                </label>
                <button type="button" [disabled]="!publicationReference().trim()" (click)="assessPublication()">Review independent publication</button>
              </fieldset>
            }
            <ul aria-label="Independently authored sections">
              @for (s of view.sections; track s.sectionNumber) {
                <li [attr.data-section-number]="s.sectionNumber">
                  <button type="button" [disabled]="locked()" (click)="openSection(s)">
                    Open section {{s.sectionNumber}}: {{s.sectionTitle}}
                  </button>
                  <small>{{s.procedureCount}} entries</small>
                </li>
              }
            </ul>
          </section>
        }
      }
      @if (section.loading()) {<p role="status">Checking this section’s exact retained version…</p>}
      @if (section.error()) {<p role="alert">{{section.error()}}</p>}
      @if (section.data(); as d) {
        <section aria-label="Exact independent catalogue section">
          <h2>{{d.sectionTitle}}</h2>
          <label>Search this exact section <input maxlength="100" [(ngModel)]="searchText" [disabled]="locked()"></label>
          <button type="button" [disabled]="locked()" (click)="search()">Search section</button>
          <p>{{d.items.length}} of {{d.totalCount}} approved-source entries on this page.</p>
          @if (d.totalCount > d.pageSize || d.page > 1) {
            <nav aria-label="Catalogue section pages">
              <button type="button" [disabled]="locked() || d.page < 2" (click)="goToPage(d.page-1)">Previous page</button>
              <span>Page {{d.page}} of {{pageCount(d)}}</span>
              <button type="button" [disabled]="locked() || d.page >= pageCount(d)" (click)="goToPage(d.page+1)">Next page</button>
            </nav>
          }
          <ul>@for (r of d.items; track r.procedureId) {
            <li><strong>{{r.sourceProcedureId}}</strong><p>{{r.sourceWording}}</p>
              @if (r.applicabilityCondition) {<p>Applicability: {{r.applicabilityCondition}}</p>}
              @if (r.expectedEvidence) {<p>Expected evidence: {{r.expectedEvidence}}</p>}
            </li>
          }</ul>
        </section>
      }
      @if (proposal(); as p) {
        <section aria-label="Exact independent catalogue action">
          <h2>{{p.prepare ? 'Review the exact draft request' : 'Review the exact publication request'}}</h2>
          <p>{{p.version}} · {{p.policy.reference}}</p>
          <p>Source SHA-256: <code>{{p.policy.sourceHash}}</code>. Content SHA-256: <code>{{p.policy.contentDigest}}</code>.</p>
          @if (p.reviewReference) {<p>Review reference: {{p.reviewReference}}</p>}
          <label><input type="checkbox" [checked]="assent()" (change)="assent.set($any($event.target).checked)">
            I reviewed the exact deployment pin and requested independent catalogue action.</label>
          <button type="button" [disabled]="busy()||!assent()" (click)="execute()">{{p.prepare?'Prepare this independent draft':'Publish this independent version'}}</button>
          <button type="button" [disabled]="busy()" (click)="cancel()">Cancel reviewed action</button>
        </section>
      }
      @if (pending()) {
        <p role="alert">Do not submit again. Read the exact original actor receipt to verify the result.</p>
        <button type="button" [disabled]="busy()" (click)="readReceipt()">Read original catalogue receipt</button>
      }
      @if (notice()) {<p role="status">{{notice()}}</p>}
    </main>
  `,
  styles:`.workspace{max-width:74rem;margin:auto;padding:1.25rem}section,fieldset{margin-block:1rem}
    label{display:block;margin:.5rem}code{overflow-wrap:anywhere}button{margin:.35rem}dd,li{margin-bottom:.65rem}`,
})
export class NativeIndependentCatalogue {
  private readonly api=inject(Api);
  private readonly session=inject(SessionService);
  private readonly wanted=signal<{owner:string;version:string}|null>(null);
  private readonly chosen=signal<Choice|null>(null);
  protected readonly library=this.api.resource(()=>{
    const chosen=this.wanted();
    return chosen&&chosen.owner===this.owner()?root+'?version='+encodeURIComponent(chosen.version):root;
  },(raw,p)=>{
    const v=decodeIndependentLibrary(raw,p),choice=this.wanted();
    if(choice&&choice.owner===this.owner()&&v.selectedVersion?.version!==choice.version)
      throw new Error('The exact requested catalogue version is not in scope.');
    return v;
  },'No independently authorized deployment catalogue is available in your current scope.');
  protected readonly section=this.api.resource(()=>{
    const x=this.chosen(), view=this.library.data();
    if(!x||x.owner!==this.owner()||!view||!samePolicy(x.policy,view.policy)||x.versionId!==view.selectedVersion?.programVersionId)return null;
    const params=new URLSearchParams();
    if(x.search)params.set('search',x.search);
    if(x.page!==1)params.set('page',String(x.page));
    const query=params.toString();
    return `${root}/${x.versionId}/sections/${x.section.sectionNumber}`+(query?'?'+query:'');
  },(raw,p)=>{
    const d=decodeIndependentSection(raw,p),expected=this.chosen();
    if(!expected||d.programVersionId!==expected.versionId||d.sectionNumber!==expected.section.sectionNumber||
      d.sectionTitle!==expected.section.sectionTitle||d.page!==expected.page||d.pageSize!==100||!samePolicy(d.policy,expected.policy)||
      (expected.search ? d.totalCount>expected.section.procedureCount : d.totalCount!==expected.section.procedureCount))
      throw new Error('This section does not match the retained deployment pin and exact version.');
    return d;
  },'This exact independent catalogue section is unavailable.');
  protected readonly newVersion=signal('');
  protected readonly validVersion=computed(()=>independentVersion.test(this.newVersion().trim()));
  protected readonly publicationReference=signal('');
  protected readonly busy=signal(false);
  protected readonly assent=signal(false);
  protected readonly notice=signal('');
  protected searchText='';
  private readonly prepared=signal<Decision|null>(null);
  private readonly unresolved=signal<Decision|null>(null);
  protected readonly proposal=computed(()=>this.prepared()?.owner===this.owner()?this.prepared():null);
  protected readonly pending=computed(()=>this.unresolved()?.owner===this.owner()?this.unresolved():null);
  protected readonly locked=computed(()=>this.busy()||!!this.proposal()||!!this.pending());
  private owner(){return this.session.staffScopeKey();}
  protected canIndependentlyPublish(v:IndependentVersion){return v.status==='DRAFT'&&v.createdByUserId!==this.session.current()?.userId;}
  protected refresh(){if(this.busy())return;this.chosen.set(null);this.library.reload();}
  protected chooseVersion(version:string){
    const owner=this.owner(), v=this.library.data()?.versions.find(v=>v.version===version);
    if(!owner||!v||this.locked())return;
    this.chosen.set(null);this.searchText='';this.publicationReference.set('');this.notice.set('');
    this.wanted.set({owner,version:v.version});
  }
  protected openSection(section:Group){
    const owner=this.owner(),v=this.library.data();
    if(!owner||!v?.selectedVersion||!v.sections.includes(section)||this.locked())return;
    this.searchText='';
    this.chosen.set({owner,policy:v.policy,versionId:v.selectedVersion.programVersionId,section,search:'',page:1});
  }
  protected search(){
    const c=this.chosen(), search=this.searchText.trim();
    if(!c||c.owner!==this.owner()||this.locked()||search.length>100)return;
    if(c.search===search&&c.page===1)this.section.reload();else this.chosen.set({...c,search,page:1});
  }
  protected pageCount(data:{totalCount:number;pageSize:number}){return Math.max(1,Math.ceil(data.totalCount/data.pageSize));}
  protected goToPage(page:number){
    const c=this.chosen(), data=this.section.data();
    if(!c||!data||c.owner!==this.owner()||this.locked()||!Number.isInteger(page)||
      page<1||page>this.pageCount(data)||page===c.page)return;
    this.chosen.set({...c,page});
  }
  protected assessPreparation(){this.assess(true);}
  protected assessPublication(){this.assess(false);}
  private assess(prepare:boolean){
    const owner=this.owner(), actor=this.session.current(), v=this.library.data(), target=v?.selectedVersion;
    if(!owner||!actor?.staff||!v||this.locked())return;
    const version=prepare?this.newVersion().trim():target?.version??'';
    const reference=prepare?null:this.publicationReference().trim();
    if(!independentVersion.test(version)||
      (prepare?!v.canPrepare||v.versions.some(x=>x.version===version):
      !v.canPublishSelected||!target||!this.canIndependentlyPublish(target)||!reference||reference.length>200))return;
    this.assent.set(false);this.notice.set('');
    this.prepared.set({owner,actorId:actor.userId,actorEpoch:actor.generation,policy:v.policy,version,prepare,
      target:prepare?null:target??null,reviewReference:reference,commandId:crypto.randomUUID()});
  }
  protected cancel(){if(!this.busy()){this.prepared.set(null);this.assent.set(false);}}
  protected async execute(){
    const d=this.proposal(), view=this.library.data();
    if(!d||!view||!this.assent()||this.busy()||this.pending()||!samePolicy(view.policy,d.policy)||
      (d.prepare?!view.canPrepare||view.versions.some(v=>v.version===d.version):
        !view.canPublishSelected||!view.selectedVersion||!this.canIndependentlyPublish(view.selectedVersion)||
        view.selectedVersion.programVersionId!==d.target?.programVersionId))return;
    this.busy.set(true);this.unresolved.set(d);this.prepared.set(null);this.assent.set(false);
    try{
      const path=root+'/versions/'+(d.prepare?'prepare':d.target!.programVersionId+'/publish');
      const fields=d.prepare?{version:d.version,sourceHash:d.policy.sourceHash}:
        {expectedContentDigest:d.policy.contentDigest,publicationReviewReference:d.reviewReference};
      const out=await this.api.command(path,{...fields,commandId:d.commandId,reviewed:true});
      if(d.owner!==this.owner())return;
      if(!out.ok){
        this.notice.set(out.unknown?'The response was lost. Read the original retained catalogue receipt.':out.message);
        if(!out.unknown&&out.code!=='idempotency.conflict')this.unresolved.set(null);
        return;
      }
      const r=decodeIndependentOutcome(out.value,'catalogue action');
      if(r.commandId!==d.commandId||!samePolicy(d.policy,r.policy))throw new Error('Wrong catalogue command result.');
      this.finish(d,r);
    }catch{if(d.owner===this.owner())this.notice.set('The outcome is not confirmed. Read the exact original actor receipt.');}
    finally{this.busy.set(false);}
  }
  protected async readReceipt(){
    const d=this.pending();if(!d||this.busy())return;
    this.busy.set(true);
    try{
      const received=await this.api.get(root+'/receipts/'+d.commandId,decodeIndependentLookup),r=received.receipt;
      if(d.owner!==this.owner())return;
      if(!received.found||!r||r.commandId!==d.commandId||r.policyId!==d.policy.id||
         r.actorUserId!==d.actorId||r.actorEpoch!==d.actorEpoch||r.action!==(d.prepare?'PREPARE':'PUBLISH')||
         (d.prepare?r.fields['version']!==d.version||r.fields['sourceHash']!==d.policy.sourceHash:
          r.fields['programVersionId']!==d.target?.programVersionId||r.fields['expectedContentDigest']!==d.policy.contentDigest||
          r.fields['publicationReviewReference']!==d.reviewReference))
        throw new Error('Wrong retained catalogue actor receipt.');
      this.finish(d,r.result);
    }catch{if(d.owner===this.owner())this.notice.set('The original catalogue receipt was not verified. Do not submit again.');}
    finally{this.busy.set(false);}
  }
  private finish(d:Decision,r:Omit<Readback,'policy'|'commandId'>){
    if(r.version!==d.version||r.sourceHash!==d.policy.sourceHash||r.contentDigest!==d.policy.contentDigest||r.procedureCount<1||
       (d.prepare?r.status!=='DRAFT'||r.createdByUserId!==d.actorId||r.approvedByUserId!==null||r.approvedAt!==null||r.publicationReviewReference!==null:
        r.status!=='PUBLISHED'||!r.approvedAt||r.programVersionId!==d.target?.programVersionId||r.createdByUserId!==d.target?.createdByUserId||
        r.approvedByUserId!==d.actorId||r.approvedByUserId===r.createdByUserId||r.publicationReviewReference!==d.reviewReference))
      throw new Error('The independent result did not match the original actor and exact version.');
    this.unresolved.set(null);this.chosen.set(null);this.newVersion.set('');this.publicationReference.set('');
    this.notice.set(d.prepare?'Verified the independent draft result.':'Verified independent publication. No engagement was changed.');
    const same=this.wanted()?.owner===d.owner&&this.wanted()?.version===d.version;
    this.wanted.set({owner:d.owner,version:d.version});
    if(same)this.library.reload();
  }
}
