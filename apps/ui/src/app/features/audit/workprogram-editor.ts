import { Component, computed, effect, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api, UNKNOWN_OUTCOME } from '../../core/api';
import { arr, bool, decode, guid, nat, nullable, obj, oneOf, sha256, str, text } from '../../core/decode';

import { FirmProcedure, firmReference } from './firm-procedure';
import { FirmTemplate } from './firm-template';
import { CustomProcedure } from './custom-procedure';

const status = oneOf('OPEN', 'SUBMITTED', 'RETURNED', 'REVIEWED', 'NOT_APPLICABLE');
const identity = { catalogCode: text, catalogVersion: nat, catalogSha256: sha256, procedureCount: nat };
const adoptionReceipt = obj({ adoptionId: guid, ...identity });
const catalog = obj({
  preview: nullable(obj({ ...identity, procedures: arr(obj({ code: text, title: text, areaCode: text, ordinal: nat,
    duePhase: oneOf('PLANNING_APPROVAL', 'FIELDWORK_SUBMISSION', 'PRE_SIGNING_REVIEW', 'POST_SIGNING_BEFORE_RELEASE') })) })),
  canApplyFirmTemplate: nullable(bool), canAddProcedure: nullable(bool), areas: nullable(arr(obj({ code: text, title: text }))),
  canAdopt: bool, adoption: nullable(obj({ id: guid, catalogCode: text, catalogVersion: nat, catalogSha256: nullable(sha256) })),
  procedures: arr(obj({ id: guid, procedureCode: text, title: text, duePhase: text, status })),
});
const draftReceipt = obj({ saved: arr(obj({ procedureId: guid, revision: nat, version: nat }), 1) });
const paper = obj({
  libraryReference: nullable(firmReference), canTailor: nullable(bool), assertion: nullable(str(250)), suggestedAssertions: (v: unknown, p: string) => v === undefined ? [] : arr(str(40), 6)(v, p), additionReason: nullable(str(2000)),
  draft: nullable(obj({ version: nat, workPerformed: str(8000), referenceText: str(14000), conclusion: str(4000), notes: str(4000) })),
  procedureId: guid, procedureCode: text, title: text, revision: nat, status, canSubmit: bool, canReview: bool,
  workPerformed: str(8000), evidenceReferences: arr(str(255), 50), conclusion: str(4000), rationale: str(4000),
});
const applicabilityReceipt = obj({ procedureCode: text, revision: nat, status, applicability: oneOf('APPLICABLE', 'NOT_APPLICABLE') });
const receipt = obj({ procedureCode: text, revision: nat, status });

@Component({
  selector: 'audit-workprogram-editor',
  host: { '(window:beforeunload)': 'beforeUnload($event)' },
  imports: [FormsModule, MatButtonModule, CustomProcedure, FirmProcedure, FirmTemplate],
  styles: [`
    :host { display: block; min-width: 0; overflow-wrap: anywhere; }
    label { display: grid; gap: .35rem; margin-block: .75rem; }
    textarea, input, select { box-sizing: border-box; min-width: 0; width: 100%; max-width: 100%; }
    dd { white-space: pre-wrap; margin-inline-start: 0; margin-block-end: .75rem; }
    .actions { flex-wrap: wrap; }
    summary { cursor: pointer; padding-block: .5rem; }
    .review { display: flex; align-items: flex-start; gap: .5rem; }
    .review input { width: auto; }
  `],
  template: `
    @if (!open()) {
      <button type="button" matButton="outlined" (click)="open.set(true)">Open audit workprogram</button>
    } @else {
      <section class="panel" aria-labelledby="workprogram-heading">
        <h2 id="workprogram-heading">Audit workprogram</h2>
        @if (program.loading() || detail.loading()) { <p role="status">Loading workprogram…</p> }
        @if (program.error() || detail.error()) {
          <p role="alert">{{ program.error() || detail.error() }}</p>
          <button type="button" matButton (click)="refresh()">Retry</button>
        }
        @if (program.data(); as data) {
          @if (data.adoption; as adopted) {
            <p>{{ adopted.catalogCode }} · Version {{ adopted.catalogVersion }} · {{ data.procedures.length }} procedures</p>
            @if (adopted.catalogSha256) { <details><summary>Adopted catalogue digest</summary><code>{{ adopted.catalogSha256 }}</code></details> }
            @if (data.canAddProcedure && data.areas?.length) {
              @if (applyingTemplate()) {
                <audit-firm-template [engagementId]="engagementId()" [adoptionId]="adopted.id" [procedureCount]="data.procedures.length"
                  [areas]="data.areas!" (finished)="finishAddition($event)" />
              } @else if (adding()) {
                <audit-custom-procedure [engagementId]="engagementId()" [adoptionId]="adopted.id" [procedureCount]="data.procedures.length"
                  [areas]="data.areas!" (finished)="finishAddition($event)" />
              } @else {
                <button type="button" matButton="outlined" [disabled]="protectedEdits() || blocked()" (click)="choose(''); adding.set(true)">Add custom procedure</button>
                @if (data.canApplyFirmTemplate) {
                  <button type="button" matButton="outlined" [disabled]="protectedEdits() || blocked()"
                    (click)="choose(''); applyingTemplate.set(true)">Apply firm template</button>
                }
              }
            }
            <label>Find a procedure
              <input type="search" placeholder="Code, title, phase or status" [disabled]="protectedEdits()"
                [ngModel]="query()" (ngModelChange)="filter($event)" />
            </label>
            <label>Procedure
              <select [disabled]="protectedEdits()" [ngModel]="code()" (ngModelChange)="choose($event)">
                <option value="">Choose a procedure ({{ matches().length }})</option>
                @for (item of matches(); track item.id) {
                  <option [value]="item.procedureCode">{{ item.procedureCode }} · {{ item.title }} · {{ label(item.status) }}</option>
                }
              </select>
            </label>
            @if (!matches().length) { <p role="status">No procedures match this search.</p> }
          } @else {
            <p>No audit workprogram has been adopted.</p>
            @if (data.canAdopt) {
              @if (preview(); as plan) {
                <h3>Review the standard audit workprogram</h3>
                <p>{{ plan.catalogCode }} · Version {{ plan.catalogVersion }} · {{ plan.sections.length }} areas · {{ plan.procedureCount }} procedures</p>
                <p>Adoption keeps this version with the engagement. Review each area's procedures and due phases before confirming.</p>
                @for (section of plan.sections; track section.code) {
                  <details>
                    <summary>{{ section.code }} · {{ section.title }} ({{ section.rows.length }})</summary>
                    <ul>
                      @for (row of section.rows; track row.code) {
                        <li><strong>{{ row.code }}</strong> · {{ label(row.duePhase) }} — {{ row.title }}</li>
                      }
                    </ul>
                  </details>
                }
                <details><summary>Catalogue digest</summary><code>{{ plan.catalogSha256 }}</code></details>
                <label class="review"><input type="checkbox" [disabled]="busy() || blocked()" [ngModel]="reviewed()"
                  (ngModelChange)="reviewed.set($event)" /> I reviewed this version and its procedures for the engagement.</label>
                <button type="button" matButton="filled" [disabled]="!reviewed() || busy() || blocked()" (click)="adopt()">Adopt standard audit workprogram</button>
              } @else {
                <p role="alert">The catalogue preview is incomplete. Reload before adopting.</p>
                <button type="button" matButton (click)="refresh()">Reload catalogue</button>
              }
            }
          }
        }
        @if (selected(); as item) {
          <h3>{{ item.procedureCode }} · {{ item.title }}</h3>
          <p>{{ label(item.status) }} · Revision {{ item.revision }}</p>
          @if (item.libraryReference) { <audit-firm-procedure [pinned]="item.libraryReference" /> }
          @if (item.suggestedAssertions.length) { <p>Helps to answer: {{ item.suggestedAssertions.join(', ') }}. This is a suggestion from the wording of the procedure.</p> }
          @if (item.assertion) {
            <dl><dt>Assertion</dt><dd>{{ item.assertion }}</dd><dt>Reason for addition</dt><dd>{{ item.additionReason }}</dd></dl>
          }
          @if (item.rationale) {
            <p><strong>{{ item.status === 'OPEN' || item.status === 'NOT_APPLICABLE' ? 'Applicability reason' : 'Review notes' }}</strong> {{ item.rationale }}</p>
          }
          @if (item.canTailor && !tailoring()) {
            <button type="button" matButton="outlined" [disabled]="protectedEdits() || blocked()" (click)="tailoring.set(true)">Change applicability</button>
          }
          @if (tailoring()) {
            <p>Changing applicability starts a new revision. Private drafts stay with the previous revision. Review the impact on any approved plan.</p>
            <label>Reason for {{ item.status === 'OPEN' ? 'exclusion' : 'reinstatement' }} (at least 10 characters)
              <textarea rows="3" maxlength="2000" [disabled]="busy()" [ngModel]="reason()" (ngModelChange)="reason.set($event)"></textarea>
            </label>
            <div class="actions">
              <button type="button" matButton="filled" [disabled]="!reasonValid() || busy() || blocked()" (click)="changeApplicability()">
                {{ item.status === 'OPEN' ? 'Mark not applicable' : 'Restore procedure' }}
              </button>
              <button type="button" matButton="outlined" [disabled]="busy() || blocked()" (click)="cancelTailoring()">Cancel change</button>
            </div>
          } @else if (item.canSubmit) {
            <label>Work performed (at least 10 characters)
              <textarea rows="4" maxlength="8000" [disabled]="busy()" [ngModel]="work()" (ngModelChange)="work.set($event)"></textarea>
            </label>
            <label>Evidence references (one document or physical file index per line, up to 50)
              <textarea rows="3" maxlength="14000" [disabled]="busy()" [ngModel]="references()" (ngModelChange)="references.set($event)"></textarea>
            </label>
            <label>Conclusion (at least 5 characters)
              <textarea rows="3" maxlength="4000" [disabled]="busy()" [ngModel]="conclusion()" (ngModelChange)="conclusion.set($event)"></textarea>
            </label>
            <button type="button" matButton="filled" [disabled]="!valid() || busy() || saving() || blocked()" (click)="save('submit')">Submit procedure for review</button>
          } @else {
            <dl>
              <dt>Work performed</dt><dd>{{ item.workPerformed || 'None recorded' }}</dd>
              <dt>Evidence references</dt><dd>{{ item.evidenceReferences.join('\\n') || 'None recorded' }}</dd>
              <dt>Conclusion</dt><dd>{{ item.conclusion || 'None recorded' }}</dd>
            </dl>
            @if (item.canReview) {
              <label>Review comments (at least 5 characters)
                <textarea rows="3" maxlength="4000" [disabled]="busy()" [ngModel]="notes()" (ngModelChange)="notes.set($event)"></textarea>
              </label>
              <div class="actions">
                <button type="button" matButton="filled" [disabled]="!valid() || busy() || saving() || blocked()" (click)="save('ACCEPT')">Accept procedure</button>
                <button type="button" matButton="outlined" [disabled]="!valid() || busy() || saving() || blocked()" (click)="save('RETURN')">Return with comments</button>
              </div>
            }
          }
        }
        @if (tailoring()) {
          <p role="status">Applicability reasons are recorded only when you confirm the change.</p>
        } @else if (saving()) {
          <p role="status">Saving private draft…</p>
        } @else if (dirty()) {
          <p role="status">Unsaved changes. Keep this page open until your draft is saved.</p>
          @if (draftError() && !blocked()) {
            <button type="button" matButton [disabled]="busy()" (click)="saveDraft()">Retry draft save</button>
          }
        } @else if (baseline().version) {
          <p role="status">Private draft saved · Version {{ baseline().version }}. This draft has not been submitted.</p>
        }
        @if (navigationAttempted() && protectedEdits()) {
          <p role="alert">You stayed on the audit plan. Wait for the save to finish or discard local changes before leaving.</p>
        }
        @if (draftError()) { <p role="alert">{{ draftError() }}</p> }
        @if (message()) { <p role="status">{{ message() }}</p> }
        <div class="actions">
          @if (dirty() || blocked()) {
            <button type="button" matButton="outlined" [disabled]="busy() || saving()" (click)="refresh()">{{ selected() ? 'Discard local changes and reload' : 'Reload catalogue' }}</button>
          }
          <button type="button" matButton="outlined" [disabled]="protectedEdits()" (click)="close()">Close and refresh plan</button>
        </div>
      </section>
    }
  `,
})
export class WorkprogramEditor {
  readonly engagementId = input.required<string>();
  /** Another page can send people straight to the procedures. */
  readonly startOpen = input(false);
  readonly closed = output<void>();
  private readonly api = inject(Api);
  private readonly base = computed(() => '/api/ui/engagements/' + this.engagementId() + '/workprogram');
  protected readonly open = linkedSignal(() => { this.engagementId(); return this.startOpen(); });
  protected readonly code = linkedSignal(() => { this.open(); return ''; });
  protected readonly query = linkedSignal(() => { this.open(); return ''; });
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly blocked = signal(false);
  protected readonly program = this.api.resource(() => this.open() ? this.base() : null, catalog);
  protected readonly preview = computed(() => {
    const data = this.program.data(), plan = data?.preview;
    if (!data?.canAdopt || data.adoption || !data.areas?.length || !plan || !plan.catalogCode.trim() || !plan.catalogVersion ||
        !plan.procedureCount || plan.procedures.length !== plan.procedureCount ||
        new Set(plan.procedures.map(row => row.code)).size !== plan.procedureCount ||
        new Set(data.areas.map(area => area.code)).size !== data.areas.length ||
        plan.procedures.some((row, i) => row.ordinal !== i + 1 || !row.title.trim() || !row.code.trim())) return null;
    const sections = data.areas.map(area => ({ ...area, rows: plan.procedures.filter(row => row.areaCode === area.code) }));
    if (sections.some(section => !section.rows.length || !section.title.trim()) ||
        sections.reduce((sum, section) => sum + section.rows.length, 0) !== plan.procedureCount) return null;
    return { ...plan, sections };
  });
  protected readonly reviewed = linkedSignal(() => { this.preview(); return false; });
  private readonly path = computed(() => this.base() + '/procedures/' + encodeURIComponent(this.code()));
  protected readonly detail = this.api.resource(() => this.open() && this.code() ? this.path() : null, paper);
  protected readonly selected = computed(() => {
    const item = this.detail.data();
    return item && this.open() && item.procedureCode === this.code() ? item : null;
  });
  protected readonly saving = signal(false);
  protected readonly draftError = linkedSignal(() => { this.selected(); return ''; });
  private readonly initial = computed(() => {
    const item = this.selected();
    const draft = item?.draft;
    return { version: draft?.version ?? 0, workPerformed: draft?.workPerformed ?? item?.workPerformed ?? '',
      referenceText: draft?.referenceText ?? item?.evidenceReferences.join('\n') ?? '',
      conclusion: draft?.conclusion ?? item?.conclusion ?? '', notes: draft?.notes ?? '' };
  });
  protected readonly baseline = linkedSignal(() => this.initial());
  protected readonly work = linkedSignal(() => this.initial().workPerformed);
  protected readonly references = linkedSignal(() => this.initial().referenceText);
  protected readonly conclusion = linkedSignal(() => this.initial().conclusion);
  protected readonly notes = linkedSignal(() => this.initial().notes);
  private readonly contents = computed(() => ({ workPerformed: this.work(), referenceText: this.references(),
    conclusion: this.conclusion(), notes: this.notes() }));
  protected readonly dirty = computed(() => {
    const base = this.baseline(), current = this.contents();
    return !!this.selected() && (!!this.draftError() || current.workPerformed !== base.workPerformed || current.referenceText !== base.referenceText ||
      current.conclusion !== base.conclusion || current.notes !== base.notes);
  });

  protected readonly tailoring = linkedSignal(() => { this.selected(); return false; });
  protected readonly reason = linkedSignal(() => { this.selected(); return ''; });
  protected readonly reasonValid = computed(() => this.reason().trim().length >= 10 && this.reason().trim().length <= 2000);
  protected readonly applyingTemplate = linkedSignal(() => { this.engagementId(); return false; });
  protected readonly adding = linkedSignal(() => { this.engagementId(); return false; });
  protected readonly protectedEdits = computed(() => this.applyingTemplate() || this.adding() || this.tailoring() || this.busy() || this.saving() || this.dirty());
  protected readonly navigationAttempted = linkedSignal(() => { this.selected(); return false; });

  confirmNavigation() {
    if (!this.protectedEdits()) return true;
    this.navigationAttempted.set(true);
    return false;
  }

  protected beforeUnload(event: BeforeUnloadEvent) {
    if (this.protectedEdits()) event.preventDefault();
  }

  constructor() {
    effect(cleanup => {
      if (!this.dirty() || this.busy() || this.saving() || this.blocked() || this.draftError()) return;
      const changes = this.contents();
      const timer = setTimeout(() => {
        if (changes === this.contents()) void this.saveDraft();
      }, 1000);
      cleanup(() => clearTimeout(timer));
    });
  }

  protected async saveDraft() {
    const item = this.selected();
    if (!item || (!item.canReview && !item.canSubmit) || !this.dirty() || this.saving() || this.busy() || this.blocked()) return;
    const snapshot = this.contents();
    const expected = { procedureId: item.procedureId, revision: item.revision, draftVersion: this.baseline().version };
    const content = item.canReview ? { kind: 'review', notes: snapshot.notes } :
      { kind: 'work', workPerformed: snapshot.workPerformed, referenceText: snapshot.referenceText, conclusion: snapshot.conclusion };
    this.saving.set(true);
    this.draftError.set('');
    const result = await this.api.command(this.base() + '/drafts', { drafts: [{ procedureCode: item.procedureCode, expected, content }] });
    this.saving.set(false);
    if (this.selected() !== item) return;
    if (!result.ok) {
      this.blocked.set(result.status === 409);
      this.draftError.set(result.status === 409 ? 'The paper or your draft changed. Copy your edits before reloading.'
        : 'Draft save could not be confirmed. Your edits are still on this page.');
      return;
    }
    try {
      const saved = decode(draftReceipt, result.value).saved[0];
      if (saved?.procedureId === expected.procedureId && saved.revision === expected.revision && saved.version === expected.draftVersion + 1) {
        this.navigationAttempted.set(false);
        this.baseline.set({ ...snapshot, version: saved.version });
        return;
      }
    } catch { /* Keep the unsaved draft on screen. */ }
    this.draftError.set(UNKNOWN_OUTCOME);
  }

  private readonly evidence = computed(() => this.references().split('\n').map(line => line.trim()).filter(Boolean));
  protected readonly valid = computed(() => {
    const item = this.selected();
    if (item?.canReview) return this.notes().trim().length >= 5 && this.notes().length <= 4000;
    return item?.canSubmit && this.work().trim().length >= 10 && this.conclusion().trim().length >= 5 &&
      this.evidence().length > 0 && this.evidence().length <= 50 && this.evidence().every(line => line.length <= 255);
  });
  protected readonly matches = computed(() => {
    const q = this.query().trim().toLowerCase();
    return (this.program.data()?.procedures ?? []).filter(p =>
      [p.procedureCode, p.title, this.label(p.duePhase), this.label(p.status)].join(' ').toLowerCase().includes(q));
  });
  protected label(value: string) { return value[0] + value.slice(1).toLowerCase().replaceAll('_', ' '); }
  protected filter(value: string) { this.query.set(value); this.choose(''); }
  protected choose(value: string) { this.code.set(value); this.message.set(''); this.blocked.set(false); }
  protected refresh() { this.message.set(''); this.blocked.set(false); this.program.reload(); this.detail.reload(); }
  protected close() { this.open.set(false); this.choose(''); this.closed.emit(); }

  protected finishAddition(code: string) {
    const template = this.applyingTemplate();
    this.applyingTemplate.set(false);
    this.adding.set(false);
    this.query.set('');
    this.choose(code);
    this.program.reload();
    if (code) this.message.set((template ? 'Applied the complete firm template.' : 'Added ' + code + '.') + ' Review the plan and risk links.');
  }

  protected cancelTailoring() {
    this.reason.set('');
    this.tailoring.set(false);
    this.navigationAttempted.set(false);
    this.message.set('');
  }

  protected async changeApplicability() {
    const item = this.selected();
    if (!item?.canTailor || !this.tailoring() || !this.reasonValid() || this.busy() || this.blocked() || this.dirty() || this.saving()) return;
    const exclude = item.status === 'OPEN';
    const applicability = exclude ? 'NOT_APPLICABLE' : 'APPLICABLE';
    const expected = { procedureId: item.procedureId, revision: item.revision, draftVersion: this.baseline().version };
    this.busy.set(true);
    this.message.set('');
    const result = await this.api.command(this.path() + '/applicability', { expected, applicability, rationale: this.reason().trim() });
    this.busy.set(false);
    if (this.selected() !== item) return;
    if (!result.ok) {
      this.blocked.set(result.unknown || result.status === 409);
      this.message.set(result.status === 409 ? 'The procedure changed or is locked. Copy your reason before reloading.' : result.message);
      return;
    }
    try {
      const saved = decode(applicabilityReceipt, result.value);
      if (saved.procedureCode === item.procedureCode && saved.revision === item.revision + 1 &&
          saved.applicability === applicability && saved.status === (exclude ? 'NOT_APPLICABLE' : 'OPEN')) {
        this.refresh();
        this.message.set('Saved revision ' + saved.revision + '.');
        return;
      }
    } catch { /* Retain the reason until the user checks the stored revision. */ }
    this.blocked.set(true);
    this.message.set(UNKNOWN_OUTCOME);
  }

  protected async adopt() {
    const plan = this.preview();
    if (!plan || !this.reviewed() || this.busy() || this.blocked()) return;
    const { catalogCode, catalogVersion, catalogSha256, procedureCount } = plan;
    this.busy.set(true);
    const result = await this.api.command(this.base() + '/adopt', { catalogCode, catalogVersion, catalogSha256, procedureCount, reviewed: true });
    this.busy.set(false);
    if (plan !== this.preview()) return;
    if (!result.ok) {
      this.message.set(result.status === 409 ? 'The engagement or catalogue changed. Reload and review the current version.' : result.message);
      this.blocked.set(result.unknown || result.status === 409);
      return;
    }
    try {
      const saved = decode(adoptionReceipt, result.value);
      if (saved.catalogCode === catalogCode && saved.catalogVersion === catalogVersion &&
          saved.catalogSha256 === catalogSha256 && saved.procedureCount === procedureCount) {
        this.refresh();
        return;
      }
    } catch { /* Require a fresh read before retrying an unconfirmed adoption. */ }
    this.blocked.set(true);
    this.message.set(UNKNOWN_OUTCOME);
  }

  protected async save(action: 'submit' | 'ACCEPT' | 'RETURN') {
    const item = this.selected();
    if (!item || this.busy() || this.saving() || this.blocked() || !this.valid() || !(action === 'submit' ? item.canSubmit : item.canReview)) return;
    const expected = { procedureId: item.procedureId, revision: item.revision, draftVersion: this.baseline().version };
    const body = action === 'submit' ? { expected, workPerformed: this.work().trim(), evidenceReferences: this.evidence(),
      conclusion: this.conclusion().trim() } : { expected, decision: action, rationale: this.notes().trim() };
    this.busy.set(true);
    this.message.set('');
    const result = await this.api.command(this.path() + (action === 'submit' ? '/submit' : '/review'), body);
    this.busy.set(false);
    if (item !== this.selected()) return;
    if (!result.ok) {
      this.blocked.set(result.unknown || result.status === 409);
      this.message.set(result.status === 409 ? 'The procedure changed or is locked. Copy your changes before reloading.' : result.message);
      return;
    }
    try {
      const saved = decode(receipt, result.value);
      if (saved.procedureCode === item.procedureCode && saved.revision === item.revision + 1 &&
          saved.status === (action === 'submit' ? 'SUBMITTED' : action === 'ACCEPT' ? 'REVIEWED' : 'RETURNED')) {
        this.refresh();
        this.message.set('Saved revision ' + saved.revision + '.');
        return;
      }
    } catch { /* An invalid receipt leaves the outcome unknown. */ }
    this.blocked.set(true);
    this.message.set(UNKNOWN_OUTCOME);
  }
}
