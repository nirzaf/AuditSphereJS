import { Component, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api, routeGuid } from '../../core/api';
import { arr, bool, guid, instant, nat, nullable, obj, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { decodeNativeSupplementalPage } from './native-supplemental-procedures';
import { SHARED } from '../../core/ui';

const revision = (v: unknown, path: string): string => {
  if (typeof v !== 'string' || !/^[1-9]\d{0,18}$/.test(v) || BigInt(v) > 9223372036854775807n)
    throw new Error('Invalid custody revision at ' + path);
  return v;
};
const nativeOnly = (v: unknown, path: string): true => {
  if (v !== true) throw new Error('Unsupported custody capability at ' + path);
  return true;
};
const custodyItem = obj({ id: guid, fileIndex: str(40), boxReference: str(40), description: str(4000), location: str(500), revision,
  createdAt: instant, createdByUserId: guid });
const movement = obj({ id: guid, revision, fromLocation: nullable(str(500)), toLocation: str(500), reason: str(300),
  movedAt: instant, movedByUserId: guid });
const scope = { nativePhysicalCustodyOnly: nativeOnly, engagementId: guid, page: nat, hasMore: bool, canManage: bool };
export const custodyList = obj({ ...scope, items: arr(custodyItem, 25) });
const procedureLinkShape = obj({ id: guid, procedureId: guid, code: str(39), title: str(200), linkedAt: instant });
const linkedProcedures = arr(procedureLinkShape, 100);
type Supplemental = ReturnType<typeof decodeNativeSupplementalPage>['items'][number];
const custodyDetailShape = obj({ ...scope, item: custodyItem, movements: arr(movement, 25) });
export function custodyDetail(raw: unknown, path: string) {
  const value = custodyDetailShape(raw, path), first = value.movements[0];
  const expectedFirst = BigInt(value.item.revision) - BigInt(value.page) * 25n;
  if (value.page > 100000 || !first || BigInt(first.revision) !== expectedFirst ||
      (value.page === 0 && first.toLocation !== value.item.location) ||
      new Set(value.movements.map(row => row.id)).size !== value.movements.length ||
      value.movements.some((row, index) => (BigInt(row.revision) !== expectedFirst - BigInt(index)) ||
        (row.revision === '1' ? row.fromLocation !== null : row.fromLocation === null) ||
        (index > 0 && value.movements[index - 1].fromLocation !== row.toLocation)) ||
      (value.hasMore !== (value.movements.at(-1)?.revision !== '1')) ||
      (value.hasMore && value.movements.length !== 25)) throw new Error('Inconsistent custody history');
  const fields = raw as Record<string, unknown>;
  const capability = fields['nativePhysicalProcedureLinks'];
  const links = fields['procedureLinks'];
  if ((capability !== undefined || links !== undefined) && capability !== true)
    throw new Error('Unsupported custody association capability');
  const procedureLinks = capability === true ? linkedProcedures(links, path + '.procedureLinks') : null;
  if (procedureLinks && (new Set(procedureLinks.map(link => link.id)).size !== procedureLinks.length ||
      new Set(procedureLinks.map(link => link.procedureId)).size !== procedureLinks.length ||
      procedureLinks.some(link => !/^MANUAL-[A-Z0-9][A-Z0-9-]{0,31}$/.test(link.code) || !link.title.trim())))
    throw new Error('Inconsistent custody association identity');
  return { ...value, procedureLinks };
}

@Component({
  selector: 'audit-physical-custody',
  imports: [FormsModule, RouterLink, MatButtonModule, ...SHARED],
  template: `
    <nav aria-label="Breadcrumb"><a [routerLink]="['/app/engagements', id(), 'audit-plan']">Audit plan</a> / <span>Physical custody</span></nav>
    <audit-page-header title="Physical custody register" eyebrow="Engagement fieldwork" description="Record internal physical file locations and custody history." />
    <p>Locations are declared by staff. This register does not verify physical possession or upload evidence. An association, where authorized, does not establish inspection or evidence sufficiency.</p>
    <button matButton="outlined" type="button" [disabled]="busy()" (click)="refresh()">Refresh recorded custody</button>
    <p role="status">{{ message() }}</p>
    @if (uncertain()) { <p role="alert">The last command could not be confirmed. No command was retried. Refresh and inspect the recorded register and history before a new request.</p> }
    <audit-state [loading]="register.loading()" [error]="register.error()" label="physical custody register" />
    @if (register.data(); as list) {
      @if (list.canManage) {
        <section class="panel" aria-label="Register a physical file">
          <h2>Register a physical file</h2>
          <form class="inline-form" (submit)="$event.preventDefault(); create()">
            <label>File index <input name="index" [(ngModel)]="form.fileIndex" required maxlength="40" /></label>
            <label>Box reference <input name="box" [(ngModel)]="form.boxReference" required maxlength="40" /></label>
            <label>Description <input name="description" [(ngModel)]="form.description" required maxlength="4000" /></label>
            <label>Location <input name="location" [(ngModel)]="form.location" required maxlength="500" /></label>
            <button matButton="filled" type="submit" [disabled]="busy() || uncertain()">Register file</button>
          </form>
        </section>
      }
      <section class="panel" aria-label="Recorded physical files">
        <h2>Recorded physical files</h2>
        <ul>@for (item of list.items; track item.id) {
          <li>{{ item.fileIndex }} · {{ item.boxReference }} · {{ item.location }}
            <button matButton type="button" [disabled]="busy()" (click)="select(item.id)" [attr.aria-label]="'View history for ' + item.fileIndex">View history</button>
          </li>
        } @empty { <li>No files are recorded on this page of the register.</li> }</ul>
        <button matButton type="button" [disabled]="busy() || list.page === 0" (click)="choosePage(list.page - 1)">Previous custody page</button>
        <button matButton type="button" [disabled]="busy() || !list.hasMore" (click)="choosePage(list.page + 1)">Next custody page</button>
      </section>
    }
    <audit-state [loading]="history.loading()" [error]="history.error()" label="custody history" />
    @if (history.data(); as detail) {
      <section class="panel" aria-label="Physical custody history">
        <h2>{{ detail.item.fileIndex }} · custody history</h2>
        <p>{{ detail.item.description }} · {{ detail.item.boxReference }}</p>
        <p>Current recorded location: {{ detail.item.location }} · Revision {{ detail.item.revision }}</p>
        <ol>@for (entry of detail.movements; track entry.id) {
          <li>Revision {{ entry.revision }} · {{ entry.reason }} · {{ entry.fromLocation === null ? 'Initial location' : entry.fromLocation }}
            → {{ entry.toLocation }} · {{ entry.movedAt }}</li>
        }</ol>
        <button matButton type="button" [disabled]="busy() || detail.page === 0" (click)="chooseHistoryPage(detail.page - 1)">Newer custody movements</button>
        <button matButton type="button" [disabled]="busy() || !detail.hasMore" (click)="chooseHistoryPage(detail.page + 1)">Older custody movements</button>
        @if (detail.procedureLinks !== null && detail.page === 0) {
          <section aria-label="Supplemental procedure associations">
            <h3>Supplemental procedure associations</h3>
            <p>Association only. The file is not inspected, moved, or accepted as evidence here.</p>
            <ul>@for (link of detail.procedureLinks; track link.id) { <li>{{ link.code }} · {{ link.title }} · {{ link.linkedAt }}</li> }
                @empty { <li>No supplemental procedures linked to this file.</li> }</ul>
            @if (detail.canManage && detail.procedureLinks.length < 100) {
              <button matButton type="button" [disabled]="busy() || uncertain() || associationLoading()"
                (click)="loadAssociations()">Choose applicable supplemental procedure</button>
            }
            @if (associationLoading()) { <p role="status">Loading exact applicable definitions.</p> }
            @if (associationError()) { <p role="alert">{{ associationError() }}</p> }
            @if (associationChoices(); as choices) {
              @if (choices.length) {
                <label>Applicable supplemental procedure
                  <select [ngModel]="associationId()" (ngModelChange)="associationChoice($event)" [disabled]="busy() || uncertain()">
                    <option value="">Select exact applicable procedure</option>
                    @for (definition of choices; track definition.id) { <option [value]="definition.id">{{ definition.code }} · {{ definition.title }}</option> }
                  </select>
                </label>
                @if (associationSelected(); as definition) {
                  <p>{{ detail.item.fileIndex }} · {{ definition.code }} · {{ definition.title }} · SHA-256 {{ definition.contentHash }}</p>
                  <label><input type="checkbox" [ngModel]="associationReviewed()" (ngModelChange)="associationReviewed.set($event)" />
                    I reviewed this exact file and supplemental procedure association.</label>
                  <button matButton="filled" type="button" [disabled]="busy() || uncertain() || !associationReviewed()"
                    (click)="linkProcedure()">Link exact procedure</button>
                }
              } @else { <p>No eligible unlinked supplemental procedure is available.</p> }
            }
          </section>
        }
        @if (detail.canManage && detail.page === 0) {
          <form (submit)="$event.preventDefault(); reviewMove()">
            <label>New recorded location <input name="toLocation" [ngModel]="destination()" (ngModelChange)="changeLocation($event)" maxlength="500" required /></label>
            <button matButton type="submit" [disabled]="busy() || uncertain() || !destination().trim()">Review recorded move</button>
          </form>
          @if (preview(); as review) {
            <section aria-label="Exact custody move review">
              <p>{{ review.index }} · Revision {{ review.expectedRevision }} · {{ review.fromLocation }} → {{ review.toLocation }}</p>
              <label><input type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" /> I reviewed this exact custody change.</label>
              <button matButton="filled" type="button" [disabled]="busy() || uncertain() || !reviewed()" (click)="move()">Record reviewed move</button>
            </section>
          }
        }
      </section>
    }
  `,
})
export class PhysicalCustody {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  readonly id = routeGuid();
  private readonly page = signal(0);
  private readonly historyPage = signal(0);
  private readonly selected = signal<string | null>(null);
  readonly busy = signal(false);
  readonly uncertain = signal(false);
  readonly message = signal('');
  readonly destination = signal('');
  readonly reviewed = signal(false);
  readonly preview = signal<{ id: string; index: string; expectedRevision: string; fromLocation: string; toLocation: string } | null>(null);
  readonly associationChoices = signal<Supplemental[] | null>(null);
  readonly associationId = signal('');
  readonly associationReviewed = signal(false);
  readonly associationError = signal('');
  readonly associationLoading = signal(false);
  private associationRequest = 0;
  private associationDetail: ReturnType<typeof custodyDetail> | null = null;
  associationSelected(): Supplemental | null {
    return this.associationChoices()?.find(definition => definition.id === this.associationId()) ?? null;
  }
  associationChoice(id: string): void {
    this.associationReviewed.set(false);
    this.associationId.set(this.associationChoices()?.some(definition => definition.id === id) ? id : '');
  }
  private clearAssociations() {
    this.associationRequest++; this.associationDetail = null; this.associationChoices.set(null); this.associationId.set('');
    this.associationReviewed.set(false); this.associationError.set(''); this.associationLoading.set(false);
  }
  async loadAssociations(): Promise<void> {
    const detail = this.history.data(), id = this.id();
    if (!id || !detail?.procedureLinks || detail.page !== 0 || !detail.canManage || this.busy() || this.uncertain() || this.associationLoading()) return;
    this.clearAssociations();
    const ticket = this.currentOwner(), request = this.associationRequest;
    const current = () => ticket() && this.associationRequest === request && this.history.data() === detail;
    this.associationLoading.set(true);
    try {
      const definitions = await this.api.get('/api/ui/engagements/' + id + '/native-manual-procedures', decodeNativeSupplementalPage);
      if (!current()) return;
      if (definitions.engagementId !== id || !definitions.canAuthor && !definitions.canPublish)
        throw new Error('Incompatible procedure scope');
      this.associationDetail = detail;
      this.associationChoices.set(definitions.items.filter(definition => definition.status === 'APPLICABLE' &&
        !detail.procedureLinks?.some(link => definition.id === link.procedureId)));
    } catch {
      if (current()) this.associationError.set('Current applicable supplemental definitions are unavailable.');
    } finally { if (ticket() && this.associationRequest === request) this.associationLoading.set(false); }
  }
  async linkProcedure(): Promise<void> {
    const detail = this.history.data(), definition = this.associationSelected();
    if (!detail?.procedureLinks || detail.procedureLinks.length >= 100 || !detail.canManage || detail.page !== 0 ||
        detail !== this.associationDetail || detail.item.id !== this.selected() || !definition || definition.status !== 'APPLICABLE' ||
        detail.procedureLinks.some(link => link.procedureId === definition.id) || !this.associationReviewed() ||
        this.busy() || this.uncertain() || !this.session.current()?.staff) return;
    this.clearAssociations();
    await this.send('/api/ui/physical-items/' + detail.item.id + '/link', { procedureId: definition.id },
      value => Boolean(guid(value, 'association receipt')), 'Association acknowledged. Checking the retained custody detail.', () => undefined);
  }
  form = { fileIndex: '', boxReference: '', description: '', location: '' };
  private generation = 0;
  private waitForRefresh = false;
  private base() { return '/api/ui/engagements/' + this.id() + '/fieldwork/physical'; }
  readonly register = this.api.resource(() => this.id() ? this.base() + '?page=' + this.page() : null, (raw, path) => {
    const list = custodyList(raw, path);
    if (list.engagementId !== this.id() || list.page !== this.page() || new Set(list.items.map(item => item.id)).size !== list.items.length)
      throw new Error('Custody register identity changed');
    return list;
  });
  readonly history = this.api.resource(() => this.id() && this.selected() ?
    this.base() + '/' + this.selected() + '?page=' + this.historyPage() : null, (raw, path) => {
      const detail = custodyDetail(raw, path);
      if (detail.engagementId !== this.id() || detail.item.id !== this.selected() || detail.page !== this.historyPage())
        throw new Error('Custody history identity changed');
      return detail;
    });
  constructor() {
    inject(DestroyRef).onDestroy(() => { this.generation++; });
    effect(() => {
      this.id(); this.session.invalidation(); this.session.current()?.userId;
      untracked(() => {
        this.generation++; this.selected.set(null); this.historyPage.set(0); this.page.set(0); this.busy.set(false);
        this.uncertain.set(false); this.waitForRefresh = false; this.message.set(''); this.clearForm(); this.changeLocation(''); this.clearAssociations();
      });
    });
    effect(() => {
      const list = this.register.data(), detail = this.history.data(), selected = this.selected();
      if (list && (!selected || detail?.item.id === selected)) untracked(() => {
        if (this.waitForRefresh) { this.waitForRefresh = false; this.uncertain.set(false); }
      });
    });
  }
  private clearForm() { this.form = { fileIndex: '', boxReference: '', description: '', location: '' }; }
  private currentOwner() {
    const generation = this.generation, id = this.id(), epoch = this.session.invalidation(), actor = this.session.current()?.userId;
    return () => generation === this.generation && id === this.id() && epoch === this.session.invalidation() && actor === this.session.current()?.userId;
  }
  refresh() {
    if (this.busy()) return;
    this.message.set('Inspect the refreshed records before starting another request.');
    this.changeLocation(''); this.clearAssociations();
    this.register.reload();
    this.history.reload();
    this.waitForRefresh = this.uncertain();
  }
  choosePage(page: number) {
    if (!this.busy() && page >= 0 && page <= 100000) { this.page.set(page); this.selected.set(null); this.changeLocation(''); this.clearAssociations(); }
  }
  chooseHistoryPage(page: number) {
    if (!this.busy() && page >= 0 && page <= 100000) { this.historyPage.set(page); this.changeLocation(''); this.clearAssociations(); }
  }
  select(id: string) {
    if (!this.busy() && this.register.data()?.items.some(item => item.id === id)) {
      this.changeLocation(''); this.clearAssociations(); this.historyPage.set(0); this.selected.set(id);
    }
  }
  changeLocation(value: string) { this.destination.set(value); this.preview.set(null); this.reviewed.set(false); }
  reviewMove() {
    const detail = this.history.data(), toLocation = this.destination().trim();
    if (!detail?.canManage || detail.page !== 0 || detail.item.id !== this.selected() || this.busy() || this.uncertain() ||
        !toLocation || toLocation.length > 500 || toLocation === detail.item.location) return;
    this.reviewed.set(false);
    this.preview.set({ id: detail.item.id, index: detail.item.fileIndex, expectedRevision: detail.item.revision,
      fromLocation: detail.item.location, toLocation });
  }
  async create() {
    if (!this.register.data()?.canManage || this.register.loading() || !this.session.current()?.staff ||
        this.busy() || this.uncertain()) return;
    const fileIndex = this.form.fileIndex.trim().toUpperCase(), boxReference = this.form.boxReference.trim(),
      description = this.form.description.trim(), location = this.form.location.trim();
    if (!/^[\u0020-\u007E]{1,40}$/.test(fileIndex) || !boxReference || boxReference.length > 40 || !description ||
        description.length > 4000 || !location || location.length > 500) return;
    await this.send(this.base(), { fileIndex, boxReference, description, location }, value => Boolean(guid(value, 'registration receipt')),
      'Physical custody registration recorded.', () => this.clearForm());
  }
  async move() {
    const detail = this.history.data(), review = this.preview();
    if (!detail?.canManage || this.history.loading() || !this.session.current()?.staff || !review || !this.reviewed() ||
        detail.page !== 0 || this.busy() || this.uncertain() || detail.item.id !== review.id || review.id !== this.selected() ||
        detail.item.location !== review.fromLocation || detail.item.revision !== review.expectedRevision ||
        this.destination().trim() !== review.toLocation) return;
    await this.send('/api/ui/physical-items/' + review.id + '/move',
      { expectedRevision: review.expectedRevision, toLocation: review.toLocation, reviewed: true }, value => value === true,
      'Custody movement recorded.', () => this.changeLocation(''));
  }
  private async send(url: string, body: unknown, acknowledge: (v: unknown) => boolean, success: string, after: () => void) {
    const current = this.currentOwner();
    this.clearAssociations(); this.busy.set(true);
    this.message.set('');
    try {
      const result = await this.api.command(url, body);
      if (!current()) return;
      this.reviewed.set(false);
      if (!result.ok) { this.message.set(result.message); this.uncertain.set(result.unknown); }
      else {
        if (!acknowledge(result.value)) throw new Error('Custody receipt did not match');
        this.message.set(success); after();
      }
      this.register.reload();
      this.history.reload();
    } catch {
      if (current()) { this.uncertain.set(true); this.preview.set(null); }
    } finally {
      if (current()) this.busy.set(false);
    }
  }
}
