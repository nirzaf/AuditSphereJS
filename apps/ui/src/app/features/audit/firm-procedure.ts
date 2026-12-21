import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { guid, nat, obj, sha256 } from '../../core/decode';
import { decodeIndependentLibrary, decodeIndependentSection } from './native-independent-catalogue-contracts';

export const firmReference = obj({ versionId: guid, rowId: guid, section: nat, page: nat, digest: sha256 });
type Reference = ReturnType<typeof firmReference>;
const root = '/api/ui/audit/library';

@Component({
  selector: 'audit-firm-procedure',
  imports: [FormsModule, MatButtonModule],
  styles: [`
    :host { display: block; overflow-wrap: anywhere; }
    label { display: grid; gap: .35rem; margin-block: .75rem; }
    select { width: 100%; min-width: 0; }
  `],
  template: `
    @if (!opened()) {
      <button type="button" matButton="outlined" [disabled]="disabled()" (click)="opened.set(true)">
        {{ pinned() ? 'Read linked firm procedure' : 'Link a published firm procedure' }}
      </button>
    } @else {
      @if (!pinned() && library.data(); as data) {
        @if (published().length) {
          <label>Published version
            <select [disabled]="disabled()" [ngModel]="version() || current()?.version" (ngModelChange)="version.set($event)">
              @for (v of published(); track v.programVersionId) {
                <option [value]="v.version">{{ v.programCode }} · {{ v.version }}</option>
              }
            </select>
          </label>
          @if (current()) {
            <label>Firm catalogue section
              <select [disabled]="disabled()" [ngModel]="section()" (ngModelChange)="section.set($event)">
                <option [ngValue]="0">Select a section</option>
                @for (group of data.sections; track group.sectionNumber) {
                  <option [ngValue]="group.sectionNumber">{{ group.sectionTitle }}</option>
                }
              </select>
            </label>
          }
        } @else { <p role="status">There is no published firm version to link.</p> }
      }
      @if (library.loading() || rows.loading()) { <p role="status">Loading catalogue…</p> }
      @if (library.error() || rows.error()) { <p role="alert">{{ library.error() || rows.error() }}</p> }
      @if (matching(); as page) {
        @if (!pinned()) {
          @if (page.totalCount > page.pageSize) {
            <div class="actions">
              <button type="button" matButton [disabled]="disabled() || page.page === 1" (click)="number.set(page.page - 1)">Previous page</button>
              <span>Page {{ page.page }}</span>
              <button type="button" matButton [disabled]="disabled() || page.page * page.pageSize >= page.totalCount" (click)="number.set(page.page + 1)">Next page</button>
            </div>
          }
          <label>Published procedure
            <select [disabled]="disabled()" [ngModel]="choice()" (ngModelChange)="choice.set($event)">
              <option value="">Select a procedure</option>
              @for (row of page.items; track row.procedureId) { <option [value]="row.procedureId">{{ row.sourceProcedureId }}</option> }
            </select>
          </label>
        }
        @if (entry(); as item) {
          <p><strong>{{ item.sourceProcedureId }}</strong> · {{ item.sectionTitle }}</p>
          <p>{{ item.sourceWording }}</p>
          @if (!pinned()) {
            <p>Write the engagement instruction separately. The source text stays in the firm library.</p>
            <label><span><input type="checkbox" [disabled]="disabled()" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" />
              I reviewed this published procedure for this engagement.</span></label>
          }
        } @else if (pinned()) { <p role="alert">The linked procedure is unavailable.</p> }
      } @else if (rows.data()) { <p role="alert">The catalogue no longer matches the selected reference.</p> }
      <button type="button" matButton [disabled]="disabled()" (click)="close()">{{ pinned() ? 'Hide firm procedure' : 'Continue without a link' }}</button>
    }
  `,
})
export class FirmProcedure {
  readonly disabled = input(false);
  readonly pinned = input<Reference | null>(null);
  private readonly api = inject(Api);
  readonly opened = linkedSignal(() => { this.pinned(); return false; });
  protected readonly version = signal('');
  protected readonly library = this.api.resource(() => this.opened() && !this.pinned()
    ? root + (this.version() ? '?version=' + encodeURIComponent(this.version()) : '') : null, decodeIndependentLibrary,
    'A current approved firm catalogue and library read access are required.');
  protected readonly published = computed(() => this.library.data()?.versions.filter(v => v.status === 'PUBLISHED') ?? []);
  protected readonly current = computed(() => {
    const selected = this.library.data()?.selectedVersion;
    return selected?.status === 'PUBLISHED' && (!this.version() || selected.version === this.version()) ? selected : null;
  });
  protected readonly section = linkedSignal(() => { this.current(); return this.pinned()?.section ?? 0; });
  protected readonly number = linkedSignal(() => { this.section(); return this.pinned()?.page ?? 1; });
  private readonly versionId = computed(() => this.pinned()?.versionId ?? this.current()?.programVersionId);
  protected readonly rows = this.api.resource(() => this.opened() && this.versionId() && this.section()
    ? root + '/' + this.versionId() + '/sections/' + this.section() + '?page=' + this.number() : null, decodeIndependentSection,
    'The linked source requires current firm library access.');
  protected readonly matching = computed(() => {
    const page = this.rows.data();
    return this.opened() && page && page.programVersionId === this.versionId() && page.sectionNumber === this.section() &&
      page.page === this.number() && page.policy.contentDigest === (this.pinned()?.digest ?? this.current()?.contentDigest) ? page : null;
  });
  protected readonly choice = linkedSignal(() => { this.matching(); return this.pinned()?.rowId ?? ''; });
  protected readonly entry = computed(() => this.matching()?.items.find(item => item.procedureId === this.choice()));
  protected readonly reviewed = linkedSignal(() => { this.entry(); return false; });
  readonly reference = computed(() => {
    const page = this.matching(), item = this.entry();
    return !this.pinned() && page && item && this.reviewed() ? { versionId: page.programVersionId, rowId: item.procedureId,
      section: page.sectionNumber, page: page.page, digest: page.policy.contentDigest, reviewed: true } : null;
  });
  protected close() { this.opened.set(false); this.version.set(''); this.reviewed.set(false); }
}
