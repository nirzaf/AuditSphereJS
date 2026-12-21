import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, UNKNOWN_OUTCOME } from '../../core/api';
import { decode, guid, nat, obj, sha256, text } from '../../core/decode';
import { decodeIndependentLibrary, decodeIndependentSection } from './native-independent-catalogue-contracts';

const receipt = obj({ adoptionId: guid, versionId: guid, digest: sha256, addedCount: nat, firstCode: text });
const root = '/api/ui/audit/library';
type Entry = { rowId: string; areaCode: string; duePhase: string; assertion: string; title: string };
const complete = (row: Entry) => !!row.areaCode && !!row.duePhase && !!row.assertion.trim() && row.title.trim().length >= 5;

@Component({
  selector: 'audit-firm-template',
  imports: [FormsModule, MatButtonModule],
  styles: [`
    :host { display:block; overflow-wrap:anywhere; }
    label { display:grid; gap:.35rem; margin-block:.75rem; }
    textarea, select, input:not([type=checkbox]) { box-sizing:border-box; width:100%; min-width:0; }
    .actions { flex-wrap:wrap; }
  `],
  template: `
    <h3>Apply a published firm template</h3>
    <p>Keep all existing work and add every procedure in this version. Write each instruction for this engagement.
      The original wording stays in the library. Entries stay on this screen until you apply the template or discard them.</p>
    @if (library.loading() || page.loading()) { <p role="status">Loading firm procedures…</p> }
    @if (library.error() || page.error()) {
      <p role="alert">{{ library.error() || page.error() }}</p>
      @if (page.error()) { <button type="button" matButton (click)="page.reload()">Retry page</button> }
    }
    @if (library.data()) {
      @if (published().length) {
        <label>Firm template version
          <select [disabled]="locked() || entries().size > 0" [ngModel]="version()" (ngModelChange)="version.set($event)">
            <option value="">Choose a published version</option>
            @for (v of published(); track v.programVersionId) {
              <option [value]="v.version">{{ v.programCode }} · {{ v.version }} · {{ v.procedureCount }} procedures</option>
            }
          </select>
        </label>
      } @else { <p role="status">There are no published firm templates.</p> }
    }
    @if (current(); as selected) {
      <details><summary>Published template digest</summary><code>{{ selected.contentDigest }}</code></details>
      @if (item(); as source) {
        <p role="status">Procedure {{ position() + 1 }} of {{ selected.procedureCount }} · {{ source.sectionTitle }}</p>
        <p><strong>{{ source.sourceProcedureId }}</strong> · {{ source.sourceWording }}</p>
        <label>Audit area
          <select [disabled]="locked()" [ngModel]="entry().areaCode" (ngModelChange)="edit('areaCode', $event)">
            <option value="">Choose an area</option>
            @for (area of areas(); track area.code) { <option [value]="area.code">{{ area.code }} · {{ area.title }}</option> }
          </select>
        </label>
        <label>Due phase
          <select [disabled]="locked()" [ngModel]="entry().duePhase" (ngModelChange)="edit('duePhase', $event)">
            <option value="">Choose a phase</option>
            <option value="PLANNING_APPROVAL">Planning approval</option>
            <option value="FIELDWORK_SUBMISSION">Fieldwork submission</option>
            <option value="PRE_SIGNING_REVIEW">Pre-signing review</option>
            <option value="POST_SIGNING_BEFORE_RELEASE">After signing, before release</option>
          </select>
        </label>
        <label>Assertion<input maxlength="250" [disabled]="locked()" [ngModel]="entry().assertion" (ngModelChange)="edit('assertion', $event)" /></label>
        <label>Engagement instruction (at least 5 characters)
          <textarea maxlength="500" [disabled]="locked()" [ngModel]="entry().title" (ngModelChange)="edit('title', $event)"></textarea>
        </label>
        <div class="actions">
          <button type="button" matButton [disabled]="!position() || locked()" (click)="move(-1)">Previous procedure</button>
          @if (position() + 1 < selected.procedureCount) {
            <button type="button" matButton [disabled]="!ready() || locked()" (click)="move(1)">Next procedure</button>
          }
        </div>
        @if (position() + 1 === selected.procedureCount) {
          <label>Reason for adding the template (at least 10 characters)
            <textarea maxlength="2000" [disabled]="locked()" [ngModel]="reason()" (ngModelChange)="reason.set($event); reviewed.set(false)"></textarea>
          </label>
          <label><span><input type="checkbox" [disabled]="!valid() || locked()" [(ngModel)]="reviewed" />
            I reviewed every instruction and the impact on the engagement plan.</span></label>
          <button type="button" matButton="filled" [disabled]="!valid() || !reviewed() || locked()" (click)="apply()">Apply complete template</button>
        }
      } @else if (page.data() && !page.loading()) { <p role="alert">This page does not match the selected template. Reload before continuing.</p> }
    }
    @if (error()) { <p role="alert">{{ error() }}</p> }
    <button type="button" matButton [disabled]="busy()" (click)="finished.emit('')">Discard entries and reload workprogram</button>
  `,
})
export class FirmTemplate {
  readonly engagementId = input.required<string>();
  readonly adoptionId = input.required<string>();
  readonly procedureCount = input.required<number>();
  readonly areas = input.required<readonly { code: string; title: string }[]>();
  readonly finished = output<string>();
  private readonly api = inject(Api);
  protected readonly busy = signal(false);
  private readonly blocked = signal(false);
  protected readonly locked = computed(() => this.busy() || this.blocked());
  protected readonly error = signal('');
  protected readonly version = signal('');
  protected readonly library = this.api.resource(() => root + (this.version() ? '?version=' + encodeURIComponent(this.version()) : ''),
    decodeIndependentLibrary, 'Current firm library access is required.');
  protected readonly published = computed(() => this.library.data()?.versions.filter(v => v.status === 'PUBLISHED') ?? []);
  protected readonly current = computed(() => {
    const selected = this.library.data()?.selectedVersion;
    return selected?.status === 'PUBLISHED' && selected.version === this.version() ? selected : null;
  });
  protected readonly position = linkedSignal(() => { this.current(); return 0; });
  protected readonly entries = linkedSignal(() => { this.current(); return new Map<number, Entry>(); });
  protected readonly reviewed = signal(false);
  protected readonly reason = signal('');
  private readonly slot = computed(() => {
    let index = this.position();
    for (const section of this.library.data()?.sections ?? []) {
      if (index < section.procedureCount) return { section, page: Math.floor(index / 100) + 1, ordinal: index + 1 };
      index -= section.procedureCount;
    }
    return null;
  });
  private readonly pageUrl = computed(() => {
    const selected = this.current(), slot = this.slot();
    return selected && slot ? root + '/' + selected.programVersionId + '/sections/' + slot.section.sectionNumber + '?page=' + slot.page : null;
  });
  protected readonly page = this.api.resource(this.pageUrl, decodeIndependentSection, 'Current firm library access is required.');
  protected readonly item = computed(() => {
    const page = this.page.data(), slot = this.slot(), selected = this.current();
    if (!page || !slot || !selected || page.programVersionId !== selected.programVersionId ||
        page.policy.contentDigest !== selected.contentDigest || page.policy.id !== this.library.data()?.policy.id ||
        page.sectionNumber !== slot.section.sectionNumber || page.totalCount !== slot.section.procedureCount ||
        page.page !== slot.page || page.pageSize !== 100) return null;
    return page.items.find(row => row.ordinal === slot.ordinal) ?? null;
  });
  protected readonly entry = computed(() => this.entries().get(this.position()) ??
    { rowId: this.item()?.procedureId ?? '', areaCode: '', duePhase: '', title: '', assertion: '' });
  protected readonly ready = computed(() => this.entry().rowId === this.item()?.procedureId && complete(this.entry()));
  protected readonly valid = computed(() => this.ready() && this.reason().trim().length >= 10 &&
    this.entries().size === this.current()?.procedureCount && [...this.entries().values()].every(complete));

  protected edit(field: Exclude<keyof Entry, 'rowId'>, value: string) {
    this.reviewed.set(false);
    this.entries.set(new Map(this.entries()).set(this.position(), { ...this.entry(), [field]: value }));
  }
  protected move(direction: -1 | 1) {
    this.reviewed.set(false);
    this.position.update(i => i + direction);
  }
  protected async apply() {
    const selected = this.current();
    if (!selected || this.locked() || !this.valid() || !this.reviewed()) return;
    const rows = Array.from({ length: selected.procedureCount }, (_, i) => this.entries().get(i)!);
    const adoptionId = this.adoptionId(), versionId = selected.programVersionId, digest = selected.contentDigest;
    this.busy.set(true);
    const result = await this.api.command('/api/ui/engagements/' + this.engagementId() + '/workprogram/adopt', {
      adoptionId, procedureCount: this.procedureCount(), reviewed: true,
      firmTemplate: { version: selected.version, versionId, digest, rows, reason: this.reason().trim() },
    });
    this.busy.set(false);
    if (selected !== this.current()) return;
    if (!result.ok) {
      this.blocked.set(result.unknown || result.status === 409 || result.status === 403);
      this.error.set(result.status === 409 ? 'Review the current workprogram. This version may already be linked or have changed.' : result.message);
      return;
    }
    try {
      const saved = decode(receipt, result.value);
      if (saved.adoptionId === adoptionId && saved.versionId === versionId && saved.digest === digest && saved.addedCount === rows.length) {
        this.finished.emit(saved.firstCode);
        return;
      }
    } catch { /* Verify the committed rows before another attempt. */ }
    this.blocked.set(true);
    this.error.set(UNKNOWN_OUTCOME);
  }
}
