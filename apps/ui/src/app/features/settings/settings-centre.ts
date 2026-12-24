import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Api } from '../../core/api';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';
import { type PageSection, SectionTabs } from '../../core/section-tabs';
import { SHARED } from '../../core/ui';
import { type NavigationProtected, UnsavedChangesDialog } from '../../core/unsaved-changes';
import { FirmSetup } from './firm-setup';
import { type Category, type Change, type Difference, differences, exportSettings, importSettings, inForce, layersOf, OTHER_SETTINGS, placeName, type Revision,
  serviceName, type Setting, settingsView, type SettingsView, target } from './settings-contracts';

const SETTINGS = '/api/ui/settings';
const same = (a: Record<string, string>, b: Record<string, string>) => Object.keys({ ...a, ...b }).every(key => a[key] === b[key]);

/** One place for every business setting: values, limits, history, and links to the settings with a screen of their own (docs/parity D-P80). */
@Component({
  selector: 'audit-settings-centre',
  imports: [MatButtonModule, RouterLink, FirmSetup, SectionTabs, ...SHARED],
  styles: `
    .controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; margin-block: 1rem; }
    label { min-width: 0; }
    input:not([type=checkbox]):not([type=file]), select, textarea { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .setting { display: grid; grid-template-columns: minmax(0, 1fr) minmax(8rem, 12rem); gap: .25rem 1.5rem; padding-block: 1rem; border-top: 1px solid var(--as-line-strong, #c7d2de); }
    .setting p { margin: .25rem 0 0; }
    .setting small { display: block; }
    .entry button { margin-top: .25rem; }
    .check { display: flex; align-items: start; gap: .5rem; margin-block: .75rem; }
    .approve { display: grid; grid-template-columns: minmax(0, 42rem); gap: .75rem; }
    .approve button { justify-self: start; }
    p, li, dd, td, th { overflow-wrap: anywhere; }
    .other { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: .75rem 1.5rem; padding: 0; list-style: none; }
    summary { cursor: pointer; padding-block: .5rem; }
    summary h3 { display: inline; }
    @media (max-width: 600px) { .setting { grid-template-columns: minmax(0, 1fr); } }
  `,
  template: `
    <audit-page-header title="Settings" description="Business rules of the firm. Recommended values apply until somebody approves another one. The limits come from the requirements." />
    <audit-state [loading]="working()" [error]="state.error()" label="settings" />
    <audit-command-message [message]="message()" [failed]="failed()" />
    @if (view(); as v) {
      @if (!v.engagement) {
        <audit-section-tabs [sections]="sections" label="Settings sections" />
        <section id="settings-setup" class="panel" aria-labelledby="firm-setup-title"><audit-firm-setup /></section>
      }
      <section id="settings-rules" class="panel" aria-labelledby="settings-title">
        <h2 id="settings-title">Business rules</h2>
        <div class="controls">
          <label>Find a setting <input type="search" name="find" autocomplete="off" [value]="term()" (input)="term.set(asInput($event).value)" /></label>
          <label>Applies to
            <select name="place" [value]="place()" (change)="place.set(asInput($event).value)">
              @if (v.engagement; as e) { <option [value]="'ENGAGEMENT:' + e.id" [selected]="place() === 'ENGAGEMENT:' + e.id">{{ e.clientName }}, {{ e.name }}</option> }
              <option value="FIRM" [selected]="place() === 'FIRM'">Whole firm</option>
              @for (route of v.services; track route) { <option [value]="'SERVICE:' + route" [selected]="place() === 'SERVICE:' + route">Service: {{ serviceName(route) }}</option> }
            </select>
          </label>
        </div>
        @if (rows().length) { <p role="status">{{ rows().length === 1 ? 'One change waits' : rows().length + ' changes wait' }} for your approval below the rules.</p> }
        @if (place() !== 'FIRM') { <p>Leave a field empty to follow {{ place().startsWith('ENGAGEMENT:') ? 'the service or the firm' : 'the firm' }}.</p> }
        @for (group of shown(); track group.category.category) {
          <details [open]="!!term() || !!v.engagement">
            <summary><h3>{{ group.category.label }}</h3> ({{ group.changed ? group.changed + ' of ' + group.items.length + ' changed here' : group.items.length + ' settings' }})</summary>
            @if (!group.editable) { <p>Read only. {{ group.category.approver === 'PARTNER' ? 'A firm-wide Partner approves these settings. The Engagement Partner approves those of one engagement.' : 'A firm-wide administrator approves these settings.' }}</p> }
            @if (group.waiting; as next) { <p role="status">Version {{ next.version }} starts on {{ next.effectiveFrom | dohaTime }}. Approving other values now replaces it.</p> }
            @for (item of group.items; track item.setting.key) {
              <div class="setting">
                <div>
                  <strong [id]="item.id + '-label'">{{ item.setting.label }}</strong>
                  <p [id]="item.id + '-about'">{{ item.setting.description }}</p>
                  <small>Now {{ item.value }} {{ item.setting.unit }} ({{ item.source }}). Recommended {{ item.setting.standard }}. Limits {{ item.setting.min }} to {{ item.setting.max }}.</small>
                  <small>{{ item.setting.impact }} {{ item.setting.reason }}</small>
                </div>
                <div class="entry">
                  <input [id]="item.id" [attr.name]="item.setting.key" inputmode="decimal" autocomplete="off" [attr.aria-labelledby]="item.id + '-label'" [attr.aria-describedby]="item.id + '-about'"
                    [placeholder]="item.inherited" [value]="item.entered" [disabled]="working() || !group.editable" (input)="enter(group.category, item.setting.key, asInput($event).value)" />
                  <small>{{ item.setting.unit }}</small>
                  @if (group.editable && item.entered) { <button matButton type="button" [disabled]="working()" [attr.aria-label]="(place() === 'FIRM' ? 'Use the recommended value: ' : 'Follow the wider value: ') + item.setting.label"
                    (click)="enter(group.category, item.setting.key, '')">{{ place() === 'FIRM' ? 'Use recommended' : 'Follow wider value' }}</button> }
                </div>
              </div>
            }
            @if (group.editable && !term()) { <button matButton type="button" [disabled]="working()" (click)="restore(group.category)">{{ place() === 'FIRM' ? 'Use all recommended values' : 'Follow the wider values' }}</button> }
          </details>
        } @empty { <p role="status">No business rule matches. See the other settings below.</p> }
      </section>

      @if (pending().length) {
        <section class="panel" aria-labelledby="approve-title">
          <h2 id="approve-title">Changes to approve</h2>
          <div class="table-scroll" tabindex="0" role="region" aria-label="Changes to approve"><table>
            <thead><tr><th scope="col">Where</th><th scope="col">Setting</th><th scope="col">Now</th><th scope="col">New</th></tr></thead>
            <tbody>@for (row of rows(); track $index) { <tr><td>{{ row.place }}</td><th scope="row">{{ row.label }}</th><td>{{ row.before }}</td><td>{{ row.after }}</td></tr> }</tbody>
          </table></div>
          <form class="approve" (submit)="$event.preventDefault(); approve()">
            <label>Start on (empty: now) <input type="date" name="start" [value]="start()" [disabled]="working()" (input)="start.set(asInput($event).value)" /></label>
            <label>Reason <textarea name="reason" rows="3" maxlength="1000" [value]="reason()" [disabled]="working()" (input)="reason.set(asInput($event).value)"></textarea></label>
            <label class="check"><input type="checkbox" name="approved" [checked]="approved()" [disabled]="working()" (change)="approved.set(asInput($event).checked)" /> I checked the changes and approve them.</label>
            <button matButton="filled" type="submit" [disabled]="working() || !approved() || reason().trim().length < 5">Approve</button>
            <button matButton type="button" [disabled]="working()" (click)="discard()">Discard the changes</button>
          </form>
        </section>
      }

      @if (!v.engagement) {
        <section id="settings-other" class="panel" aria-labelledby="other-title">
          <h2 id="other-title">Other settings</h2>
          <p>These have a screen of their own.</p>
          <ul class="other">
            @for (item of others(); track item.label) { <li><a [routerLink]="item.link">{{ item.label }}</a><small> · {{ item.group }}</small><br />{{ item.about }}</li> }
            @empty { <li>No other setting matches.</li> }
          </ul>
        </section>
      }

      <section id="settings-history" class="panel" aria-labelledby="history-title">
        <h2 id="history-title">History</h2>
        @if (history().length) {
          <ul>
            @for (row of history(); track row.revision.id) {
              <li>
                <strong>{{ row.label }}, version {{ row.revision.version }}</strong>, approved by {{ row.revision.approvedBy }} on {{ row.revision.approvedAt | dohaTime }}{{ row.revision.waiting ? ', starts on ' : '' }}@if (row.revision.waiting) { {{ row.revision.effectiveFrom | dohaTime }} }: {{ row.revision.reason }}
                <ul>@for (change of row.changes; track change.label) { <li>{{ change.label }}: {{ change.before }} → {{ change.after }}</li> } @empty { <li>No value changed.</li> }</ul>
                @if (row.editable) { <button matButton type="button" [disabled]="working()" (click)="reuse(row.revision)" [attr.aria-label]="'Use the values of ' + row.label + ', version ' + row.revision.version">Use these values</button> }
              </li>
            }
          </ul>
          @if (!v.historyComplete) { <p>Older approvals are kept but not shown.</p> }
        } @else { <p>Nothing was approved yet. The recommended values apply.</p> }
      </section>

      @if (!v.engagement) {
        <section id="settings-copy" class="panel" aria-labelledby="copy-title">
          <h2 id="copy-title">Copy to another installation</h2>
          <p>The file holds the values of the firm and its services. It holds no person, client, password or key.</p>
          <button matButton="outlined" type="button" (click)="download()">Export settings</button>
          <label>Import settings <input type="file" accept="application/json,.json" [disabled]="working()" (change)="read($event)" /></label>
        </section>
      }
    }
  `,
})
export class SettingsCentre implements NavigationProtected {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly dialog = inject(MatDialog);
  private readonly query = toSignal(inject(ActivatedRoute).queryParamMap);
  private readonly engagementId = computed(() => { const id = this.query()?.get('engagementId')?.toLowerCase(); return id && guidPattern.test(id) ? id : null; });
  protected readonly state = this.api.resource(() => SETTINGS + (this.engagementId() ? `?engagementId=${this.engagementId()}` : ''), settingsView, 'Only firm-wide Partners and administrators open the settings.');
  /** While the settings are read again, the page keeps showing the ones it has. */
  protected readonly view = linkedSignal<{ data: SettingsView | null; error: string; place: string }, SettingsView | null>({
    source: () => ({ data: this.state.data(), error: this.state.error(), place: this.scope() }),
    computation: (now, before) => now.data ?? (now.error || before?.source.place !== now.place ? null : before.value) });
  protected readonly term = signal('');
  protected readonly place = signal('FIRM');
  /** What was entered and not approved yet, by category and place. */
  private readonly drafts = signal<ReadonlyMap<string, Record<string, string>>>(new Map());
  protected readonly start = signal('');
  protected readonly reason = signal('');
  protected readonly approved = signal(false);
  protected readonly busy = signal(false);
  protected readonly working = computed(() => this.busy() || this.state.loading());
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly sections: readonly PageSection[] = [{ id: 'settings-setup', label: 'Firm setup' }, { id: 'settings-rules', label: 'Business rules' }, { id: 'settings-other', label: 'Other settings' },
    { id: 'settings-history', label: 'History' }, { id: 'settings-copy', label: 'Copy' }];
  protected readonly serviceName = serviceName;
  protected readonly asInput = (event: Event) => event.target as HTMLInputElement;
  private readonly scope = computed(() => `${this.session.staffScopeKey()} ${this.engagementId()}`);

  constructor() {
    effect(() => { this.scope(); const id = this.engagementId(); untracked(() => { this.discard(); this.message.set(''); this.busy.set(false); this.place.set(id ? `ENGAGEMENT:${id}` : 'FIRM'); }); });
  }

  private readonly matches = computed(() => { const words = this.term().trim().toLowerCase().split(/\s+/).filter(Boolean); return (text: string) => words.every(word => text.toLowerCase().includes(word)); });
  protected readonly others = computed(() => OTHER_SETTINGS.filter(item => this.matches()(`${item.group} ${item.label} ${item.about}`)));
  protected readonly shown = computed(() => {
    const v = this.view(), place = this.place(), matches = this.matches();
    if (!v) return [];
    const layers = layersOf(place, v), level = place.split(':', 1)[0] as Setting['levels'][number];
    return v.categories.map(category => {
      const entered = this.entered(category, place);
      return {
        category, changed: Object.keys(entered).length, editable: level === 'ENGAGEMENT' ? category.canApproveEngagement : category.canApprove,
        waiting: v.history.find(row => row.waiting && row.category === category.category && row.scopeKey === place && row.version === category.scopes.find(scope => scope.scopeKey === place)?.version),
        items: category.settings.filter(setting => setting.levels.includes(level) && matches(`${category.label} ${setting.label} ${setting.description}`)).map(setting => {
          const now = inForce(category, setting.key, layers);
          return { setting, id: `setting-${setting.key}`, value: now.value, source: now.from ? placeName(now.from, v) : 'recommended', entered: entered[setting.key] ?? '',
            inherited: inForce(category, setting.key, layers.slice(1)).value };
        }),
      };
    }).filter(group => group.items.length);
  });
  private approvedValues(category: Category, scopeKey: string) { return category.scopes.find(scope => scope.scopeKey === scopeKey)?.overrides ?? {}; }
  private entered(category: Category, scopeKey: string) { return this.drafts().get(`${category.category} ${scopeKey}`) ?? this.approvedValues(category, scopeKey); }

  protected readonly pending = computed(() => {
    const v = this.view();
    return !v ? [] : v.categories.flatMap(category => category.scopes.map(({ scopeKey, version }) => ({ category, scopeKey, version, draft: this.drafts().get(`${category.category} ${scopeKey}`) }))
      .flatMap(({ draft, ...rest }) => draft && !same(draft, this.approvedValues(category, rest.scopeKey)) ? [{ ...rest, draft }] : []));
  });
  protected readonly rows = computed<Difference[]>(() => this.pending().flatMap(({ category, scopeKey, draft }) => differences(category, scopeKey, this.approvedValues(category, scopeKey), draft, this.view()!)));
  protected readonly history = computed(() => {
    const v = this.view();
    return !v ? [] : v.history.flatMap(revision => {
      const category = v.categories.find(item => item.category === revision.category);
      if (!category || !this.matches()(category.label)) return [];
      const before = v.history.find(row => row.category === revision.category && row.scopeKey === revision.scopeKey && row.version === revision.version - 1);
      return [{ revision, label: `${category.label}, ${placeName(revision.scopeKey, v)}`, changes: differences(category, revision.scopeKey, before?.overrides ?? {}, revision.overrides, v),
        editable: revision.scopeKey.startsWith('ENGAGEMENT:') ? category.canApproveEngagement : category.canApprove }];
    });
  });

  async confirmNavigation(): Promise<boolean> {
    if (this.busy()) return false;
    if (!this.pending().length) return true;
    const choice: unknown = await firstValueFrom(this.dialog.open(UnsavedChangesDialog, { data: { allowSave: false } }).afterClosed());
    if (choice === 'discard') this.discard();
    return choice === 'discard';
  }

  private draft(category: string, scopeKey: string, values: Record<string, string>) {
    this.drafts.update(drafts => new Map(drafts).set(`${category} ${scopeKey}`, values)); this.approved.set(false); this.message.set('');
  }
  protected enter(category: Category, key: string, value: string) {
    const { [key]: _old, ...rest } = this.entered(category, this.place());
    this.draft(category.category, this.place(), value.trim() ? { ...rest, [key]: value.trim() } : rest);
  }
  protected restore(category: Category) { this.draft(category.category, this.place(), {}); }
  protected reuse(revision: Revision) {
    // A setting that no longer exists cannot come back.
    const known = this.view()!.categories.find(item => item.category === revision.category)!.settings.map(setting => setting.key);
    this.draft(revision.category, revision.scopeKey, Object.fromEntries(Object.entries(revision.overrides).filter(([key]) => known.includes(key))));
    this.place.set(revision.scopeKey);
    this.tell('Review the values below, then approve them.', false);
  }
  protected discard() { this.drafts.set(new Map()); this.start.set(''); this.reason.set(''); this.approved.set(false); }
  private tell(message: string, failed: boolean) { this.failed.set(failed); this.message.set(message); }

  protected async approve(): Promise<void> {
    const changes: Change[] = this.pending().map(({ category, scopeKey, version, draft }) => ({ category: category.category, ...target(scopeKey), version, overrides: draft }));
    if (this.working() || !changes.length || !this.approved() || this.reason().trim().length < 5) return;
    const scope = this.scope();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command<unknown>(`${SETTINGS}/approvals`, { changes, effectiveFrom: this.start() || null, reason: this.reason().trim(), approved: true });
    if (this.scope() !== scope) return;
    this.busy.set(false);
    this.tell(result.ok ? this.start() ? `Approved. The settings start on ${this.start()}.` : 'Approved. The settings apply now.' : result.message, !result.ok);
    // A refusal keeps what was entered. After an unknown outcome the history shows what was saved.
    if (result.ok) this.discard();
    if (result.ok || result.unknown || result.status === 409) this.state.reload();
  }

  protected download() {
    const v = this.view(), now = new Date();
    if (!v) return;
    const link = document.createElement('a'), url = URL.createObjectURL(new Blob([exportSettings(v, now)], { type: 'application/json' }));
    link.href = url; link.download = `auditsphere-settings-${now.toISOString().slice(0, 10)}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  protected async read(event: Event): Promise<void> {
    const input = this.asInput(event), file = input.files?.[0], v = this.view();
    input.value = '';
    if (!file || !v) return;
    const scope = this.scope();
    try {
      if (file.size > 200_000) throw new Error('too large');
      const { changes, skipped } = importSettings(await file.text(), v);
      if (this.scope() !== scope) return;
      this.drafts.set(new Map(changes.map(change => [`${change.category} ${change.serviceRoute ? `SERVICE:${change.serviceRoute}` : 'FIRM'}`, change.overrides])));
      this.approved.set(false);
      this.tell([changes.length ? 'Review the imported values below, then approve them.' : 'The file holds nothing new for you to approve.', ...skipped].join(' '), false);
    } catch { if (this.scope() === scope) this.tell('This is not a settings file of AuditSphere. Nothing was imported.', true); }
  }
}
