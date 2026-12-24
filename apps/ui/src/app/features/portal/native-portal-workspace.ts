import { Component, computed, inject, linkedSignal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, bool, date, guid, nat, obj, oneOf, str, type Decoder } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { delegatedSummary } from './pbc-summary-delegation-contracts';
import { PortalFinalDocuments } from './final-documents';
import { portalTermsState } from './native-portal-account';
import { assertDistinct,portalTextRequestSummary } from '../engagements/portal-text-pbc-contracts';

function literal<const T extends boolean | number | null>(expected: T): Decoder<T> {
  return (v,p) => { if (v !== expected) throw new Error(p + ': inconsistent native portal scope'); return expected; };
}
const calendarDate: Decoder<string> = (v,p) => {
  const value = date(v,p), time = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(time.getTime()) || time.toISOString().slice(0,10) !== value) throw new Error(p + ': invalid calendar date');
  return value;
};
const framework: Decoder<string> = (v,p) => {
  const value = str(200)(v,p);
  if (!value.trim()) throw new Error(p + ': missing framework');
  return value;
};
const currency: Decoder<string> = (v,p) => {
  const value = str(3)(v,p);
  if (!/^[A-Z]{3}$/.test(value)) throw new Error(p + ': invalid currency');
  return value;
};
const packageSummary = obj({ id: guid, framework, periodStart: calendarDate, periodEnd: calendarDate, currency });
const root = obj({
  nativeValidatedPackagesOnly: literal(true), engagementCount: literal(1),
  firstSignIn: obj({completed:literal(true),identityPath:oneOf('UNOBSERVED'),canComplete:literal(false),message:str(2000)}),
  pendingOnboarding:literal(null),nativePortalTextPbcAvailable:(v:unknown)=>v===true,
  requests:(v:unknown,path:string)=>v===null?null:arr(portalTextRequestSummary,50)(v,path),
  hasMoreRequests:(v:unknown,path:string)=>v===null?null:bool(v,path),
  nativeDelegatedSummaries:(v:unknown,p:string)=>v===undefined||v===null?null:arr(delegatedSummary,100)(v,p),
  nativeUnsignedManagementLettersAvailable:(v:unknown)=>v===true,
  representationLetterAvailable:(v:unknown)=>v===true,
  nativePublishedJournalsAvailable:(v:unknown)=>v===true,
  packages:arr(packageSummary,50),asOfDateUtc:calendarDate,hasMorePackages:bool,packagePage:nat,packagePageSize:nat,
});
export const decodeNativePortalWorkspace: Decoder<ReturnType<typeof root>> = (v,p) => {
  const x = root(v,p);
  if (x.packagePage > 10000 || ![10,25,50].includes(x.packagePageSize) || x.packages.length > x.packagePageSize ||
      (x.hasMorePackages && x.packages.length !== x.packagePageSize) ||
      new Set(x.packages.map(item => item.id)).size !== x.packages.length ||
      x.packages.some(item => item.periodEnd < item.periodStart))
    throw new Error(p + ': invalid native package page');
  if(x.nativePortalTextPbcAvailable){
    if(!x.requests||x.hasMoreRequests===null||(x.hasMoreRequests&&x.requests.length!==50)||
      x.requests.some(r=>r.periodEnd<r.periodStart||(r.canReply&&!r.canWrite)))throw new Error(p+': invalid exact portal request page');
    assertDistinct(x.requests.map(r=>r.id),'assigned portal requests');
  }else if(x.requests!==null||x.hasMoreRequests!==null)throw new Error(p+': unsupported portal request data');
  if(x.nativeDelegatedSummaries){
    assertDistinct(x.nativeDelegatedSummaries.map(row=>row.id),'delegated summaries');
    if(x.nativeDelegatedSummaries.some(row=>x.requests?.some(own=>own.id===row.id)))throw new Error(p+': mixed primary and delegated scope');
  }
  return x;
};

@Component({
  selector:'audit-native-portal-workspace', imports: [RouterLink, MatButtonModule, PortalFinalDocuments, ...SHARED],
  template: `
    <audit-page-header title="Client portal" description="Validated financial packages, explicitly shared management records and, after the release, your final documents." />
    <audit-portal-final-documents />
    @if (!finished()) {
      <nav aria-label="Portal account"><a matButton routerLink="/portal/account">Portal account and terms</a></nav>
      <button matButton type="button" [disabled]="terms.loading() || packages.loading()" (click)="terms.reload()">Refresh portal workspace</button>
    }
    <audit-state [loading]="terms.loading()" [error]="terms.error()" label="current portal access" />
    @if (terms.data(); as t) {
      @if (!t.completed) {
        <p>Your portal account needs current terms acceptance before validated packages can be shown.</p>
        <a matButton routerLink="/portal/account">Review exact portal terms</a>
      } @else {
        <audit-state [loading]="packages.loading()" [error]="packages.error()" label="current validated financial packages" />
        @if (packages.data(); as page) {
          @if (page.nativePortalTextPbcAvailable && page.requests; as requests) {
            <section class="panel" aria-label="Text requests assigned to your portal membership">
              <h2>Client portal text requests</h2>
              <p>Only explicitly shared requests are listed. Any allowed local staging is shown within the assigned request; summary-only access, where available, is separate.</p>
              @for (req of requests;track req.id) {
                <p><a [routerLink]="['/portal/text-requests',req.id]">{{req.objective}}</a> · requested date {{req.dueDate}}</p>
              } @empty {<p>No current text requests assigned to your portal membership on this page.</p>}
              <nav aria-label="Text request pages">
                <button matButton type="button" [disabled]="requestPage()===0||packages.loading()" (click)="goRequests(-1)">Previous requests</button>
                <span aria-live="polite">Page {{requestPage()+1}}</span>
                <button matButton type="button" [disabled]="!page.hasMoreRequests||requestPage()>=10000||packages.loading()" (click)="goRequests(1)">Next requests</button>
              </nav>
            </section>
          } @else {
            <p>Document requests (PBC) are unavailable in this workspace.</p>
          }
          @if (page.nativeDelegatedSummaries;as summaries) {
            <section class="panel" aria-label="Delegated request summaries">
              <h2>Delegated request summaries</h2>
              <p>This view checks the latest 50 unexpired delegations. Only approved summaries, identifiers and due dates are visible. Threads, files and replies are not accessible.</p>
              @for (item of summaries;track item.id) {
                <p><a [routerLink]="['/portal/delegated-summaries',item.id]">{{item.summary}}</a> · due {{item.dueDate}}</p>
              } @empty {<p>No current summaries are available in this window.</p>}
            </section>
          }
          @if (page.nativeUnsignedManagementLettersAvailable) {
            <p><a routerLink="/portal/unsigned-management-letters">Unsigned management letter drafts</a></p>
          }
          @if (page.representationLetterAvailable) {
            <section class="panel" aria-labelledby="portal-representation"><h2 id="portal-representation">Representation letter</h2>
              <p>Your auditors prepared the letter that your management signs before the audit report is issued.</p>
              <p><a matButton="filled" routerLink="/portal/representation-letter">Open the letter</a></p></section>
          }
          @if (page.nativePublishedJournalsAvailable) {
            <p><a routerLink="/portal/published-journals">Published adjustment journals</a></p>
          }
          <section class="panel" aria-labelledby="native-portal-packages">
            <h2 id="native-portal-packages">Financial packages for management review</h2>
            @for (p of page.packages; track p.id) {
              <p><a [routerLink]="['/portal/accounting/packages', p.id]">{{ p.framework }} · {{ p.periodStart }} to {{ p.periodEnd }} · {{ p.currency }}</a></p>
            } @empty {
              <p>No current validated packages on this page.</p>
            }
            <nav class="actions" aria-label="Financial package pages">
              <button matButton type="button" [disabled]="page.packagePage === 0 || packages.loading()" (click)="previous()">Previous packages</button>
              <span aria-live="polite">Page {{ page.packagePage + 1 }} · {{ page.packages.length }} shown</span>
              <button matButton type="button" [disabled]="!page.hasMorePackages || page.packagePage >= 10000 || packages.loading()" (click)="next()">Next packages</button>
            </nav>
          </section>
        }
      }
    }
  `,
})
export class NativePortalWorkspace {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly scope = computed(() => {
    const s = this.session.current();
    return s?.staff === false && s.nativePortalAccount && !this.session.opening() ? JSON.stringify([s.userId,s.firmId,s.generation,this.session.invalidation()]) : null;
  });
  /** No engagement is open to the client any more: only the released documents are left. */
  protected readonly finished = computed(() => this.session.current()?.engagements?.length === 0);
  readonly terms = this.api.resource(() => this.scope() && !this.finished() ? '/api/ui/portal/first-sign-in' : null, portalTermsState);
  private readonly page = linkedSignal({source: this.scope,computation: () => 0});
  readonly requestPage=linkedSignal({source:this.scope,computation:()=>0});
  goRequests(step:-1|1){
    if(this.packages.loading()||!this.packages.data()?.nativePortalTextPbcAvailable||
       step===1&&!this.packages.data()?.hasMoreRequests)return;
    this.requestPage.update(current=>Math.min(10000,Math.max(0,current+step)));
  }
  readonly packages = this.api.resource(() => this.scope() && this.terms.data()?.completed ?
    '/api/ui/portal?page='+this.requestPage()+'&pageSize=50&packagePage=' + this.page() + '&packagePageSize=10' : null, (v,p) => {
      const page = decodeNativePortalWorkspace(v,p);
      if (!this.terms.data()?.completed || page.packagePage !== this.page() || page.packagePageSize !== 10)
        throw new Error('Validated package page does not match current portal scope');
      return page;
    });
  previous(): void { if (this.packages.data()?.packagePage && !this.packages.loading()) this.page.update(p => Math.max(0,p-1)); }
  next(): void { if (this.packages.data()?.hasMorePackages && !this.packages.loading()) this.page.update(p => Math.min(10000,p+1)); }
}
