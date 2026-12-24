import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { FormField, disabled, form, required } from '@angular/forms/signals';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { arr, guid, instant, nat, nullable, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';

const GRADES = { ENGAGEMENT_PARTNER: 'Engagement Partner', AUDIT_MANAGER: 'Audit manager', AUDIT_SUPERVISOR: 'Audit supervisor', AUDIT_SENIOR: 'Audit senior',
  AUDIT_ASSOCIATE: 'Audit associate', AUDIT_JUNIOR: 'Audit junior' } as const;
type Grade = keyof typeof GRADES;
const grade = oneOf<Grade>(...Object.keys(GRADES) as Grade[]);
export const staffGrades = obj({ today: str(10), people: arr(obj({ userId: guid, name: str(400), email: str(320), grades: arr(grade, 6),
  history: arr(obj({ id: guid, grade, from: str(10), until: nullable(str(10)), version: nat, recordedBy: str(400), recordedAt: instant }), 500) }), 1000) });
const URL = '/api/ui/administration/staff-grades', NONE = 'NONE';

/** The grade of each person. It decides who can be Engagement Partner or manager of an engagement (docs/parity D-P82). */
@Component({
  selector: 'audit-staff-grades',
  imports: [FormField, MatButtonModule, ...SHARED],
  styles: `
    form { display: grid; grid-template-columns: minmax(0, 42rem); gap: .5rem; margin-block-start: 1rem; }
    form button { justify-self: start; }
    select, input:not([type=checkbox]) { display: block; box-sizing: border-box; width: 100%; min-width: 0; }
    .check { display: flex; align-items: start; gap: .5rem; }
    p, li, td, th { overflow-wrap: anywhere; }
  `,
  template: `
    <section class="panel" aria-labelledby="staff-grades-title">
      <h2 id="staff-grades-title">Staff grades</h2>
      <p>Only a person with the grade Engagement Partner can lead an engagement and sign its report. Managers review the work. A grade gives no access by itself.</p>
      <audit-state [loading]="state.loading() || busy()" [error]="state.error()" label="staff grades" />
      <audit-command-message [message]="message()" [failed]="failed()" />
      @if (state.data(); as d) {
        @if (d.people.length) {
          <div class="table-scroll" tabindex="0" role="region" aria-label="Staff grades"><table>
            <thead><tr><th scope="col">Person</th><th scope="col">Grade now</th><th scope="col">Next</th></tr></thead>
            <tbody>
              @for (row of rows(); track row.userId) { <tr><th scope="row">{{ row.name }}</th><td>{{ row.now }}</td><td>{{ row.next }}</td></tr> }
            </tbody>
          </table></div>
          <form aria-labelledby="staff-grades-title" (submit)="$event.preventDefault(); record()">
            <label for="staff-grade-person">Person</label>
            <select id="staff-grade-person" [formField]="fields.userId">
              <option value="">Choose</option>
              @for (person of d.people; track person.userId) { <option [value]="person.userId">{{ person.name }}, {{ person.email }}</option> }
            </select>
            @if (person(); as chosen) {
              <label for="staff-grade-grade">New grade</label>
              <select id="staff-grade-grade" [formField]="fields.grade">
                <option value="">Choose</option>
                @for (item of chosen.grades; track item) { <option [value]="item">{{ names[item] }}</option> }
                @if (chosen.history[0]; as latest) { @if (!latest.until) { <option value="NONE">No grade any more</option> } }
              </select>
              @if (!chosen.grades.includes('ENGAGEMENT_PARTNER')) { <p>To make this person an Engagement Partner, assign the Partner role first.</p> }
              <label for="staff-grade-from">From</label>
              <input id="staff-grade-from" type="date" [formField]="fields.from" />
              <label class="check"><input type="checkbox" [formField]="fields.reviewed" /> I checked the qualification of this person.</label>
              <button matButton="filled" type="submit" [disabled]="busy() || fields().invalid()">Record the grade</button>
              @if (chosen.history.length) {
                <h3>Earlier grades</h3>
                <ul>@for (row of chosen.history; track row.id) { <li>{{ names[row.grade] }}, from {{ row.from }}{{ row.until ? ' until ' + row.until : '' }}, recorded by {{ row.recordedBy }} on {{ row.recordedAt | dohaTime }}</li> }</ul>
              }
            }
          </form>
        } @else { <p>Nobody works on engagements yet. Bind people and assign roles first.</p> }
      }
    </section>
  `,
})
export class StaffGrades {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  protected readonly names = GRADES;
  protected readonly state = this.api.resource(() => URL, staffGrades, 'Only a firm-wide administrator records staff grades.');
  protected readonly busy = signal(false);
  protected readonly message = signal('');
  protected readonly failed = signal(false);
  protected readonly rows = computed(() => { const d = this.state.data(); return !d ? [] : d.people.map(person => {
    const now = person.history.find(row => row.from <= d.today && (!row.until || row.until > d.today)), next = person.history.find(row => row.from > d.today);
    return { userId: person.userId, name: person.name, now: now ? GRADES[now.grade] : 'None', next: next ? `${GRADES[next.grade]} from ${next.from}` : now?.until ? `None from ${now.until}` : '' };
  }); });
  protected readonly model = linkedSignal(() => ({ userId: '', grade: '', from: this.state.data()?.today ?? '', reviewed: false }));
  protected readonly person = computed(() => this.state.data()?.people.find(item => item.userId === this.model().userId) ?? null);
  protected readonly fields = form(this.model, p => { required(p.userId); required(p.grade); required(p.from); required(p.reviewed); disabled(p, () => this.busy()); });
  private readonly scope = computed(() => this.session.staffScopeKey());

  constructor() {
    effect(() => { this.scope(); untracked(() => { this.busy.set(false); this.message.set(''); }); });
    // Another person: the grade and the check start again.
    effect(() => { this.fields.userId().value(); untracked(() => this.model.update(value => ({ ...value, grade: '', reviewed: false }))); });
  }

  protected async record(): Promise<void> {
    const person = this.person();
    if (this.busy() || this.fields().invalid() || !person) return;
    const scope = this.scope(), { grade, from } = this.model();
    this.busy.set(true); this.message.set('');
    const result = await this.api.command<unknown>(URL, { userId: person.userId, grade: grade === NONE ? null : grade, from, version: person.history[0]?.version ?? 0, reviewed: true });
    if (this.scope() !== scope) return;
    this.busy.set(false); this.failed.set(!result.ok);
    this.message.set(result.ok ? `Recorded for ${person.name}.` : result.message);
    if (result.ok || result.unknown || result.status === 409) this.state.reload();
  }
}
