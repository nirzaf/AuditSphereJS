import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Subscription, timeout } from 'rxjs';
import { guidPattern } from '../../core/contracts';
import { SessionService } from '../../core/session';
import { decodeOpeningBalance } from './operational-opening-balances';

export interface NativeOpeningSetup {
  period: { id: string; code: string; start: string; end: string; basis: string; currency: string; status: 'DRAFT'; revision: '1' };
  canPrepare: boolean;
  canApprove: boolean;
}
const record = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid opening setup');
  return v as Record<string, unknown>;
};
export function decodeOpeningSetup(value: unknown, currency: unknown): NativeOpeningSetup {
  const s = record(value), p = record(s['period']);
  if (typeof s['canPrepare'] !== 'boolean' || typeof s['canApprove'] !== 'boolean' || s['canPrepare'] && s['canApprove'] ||
      typeof p['id'] !== 'string' || !guidPattern.test(p['id']) || p['status'] !== 'DRAFT' || p['revision'] !== '1' ||
      p['currency'] !== currency || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) ||
      !['code','basis','start','end'].every(k => typeof p[k] === 'string' && !!String(p[k]).trim()) ||
      !['start','end'].every(k => /^\d{4}-\d{2}-\d{2}$/.test(String(p[k]))) || String(p['start']) > String(p['end']))
    throw new Error('Invalid first native opening period');
  return value as NativeOpeningSetup;
}
const line = () => ({ accountCode: '', debit: '0', credit: '0' });
type Line = ReturnType<typeof line>;
const hex = /^[a-f0-9]{64}$/i;
function micros(v: string): bigint {
  if (!/^(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/.test(v)) throw new Error('Invalid amount');
  const [whole, fraction = ''] = v.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}
export function balancedNativeOpening(lines: Line[]): boolean {
  try {
    const codes = new Set<string>(); let net = 0n;
    if (lines.length < 2 || lines.length > 5000) return false;
    for (const l of lines) {
      const code = l.accountCode.trim(), d = micros(l.debit), c = micros(l.credit);
      if (!code || code.length > 100 || codes.has(code) || (d === 0n) === (c === 0n)) return false;
      codes.add(code); net += d - c;
    }
    return net === 0n;
  } catch { return false; }
}
@Component({
  selector: 'audit-native-manual-opening', imports: [FormsModule, MatButtonModule],
  template: `<section aria-label="First native opening balances">
    <h3>First native opening balances</h3>
    <p>{{ setup().period.code }} · {{ setup().period.start }} · {{ setup().period.currency }}</p>
    <p>Balance-sheet amounts only. No AR/AP open items or predecessor are supported here. The evidence reference and SHA-256 are supplied by staff, not verified uploads.</p>
    <button matButton type="button" [disabled]="busy()" (click)="load()">Refresh native opening balances</button>
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (snapshot(); as saved) {
      <p>{{ saved.approvedByUserId ? 'Independently approved native opening' : 'Awaiting independent opening approval' }}</p>
      <p>Evidence: {{ saved.evidenceReference }} · SHA-256 {{ saved.evidenceSha256 }}</p>
      <p>Manifest SHA-256 {{ saved.manifestSha256 }}</p>
      <table><caption>Retained native opening balances</caption><thead><tr><th>Account</th><th>Debit</th><th>Credit</th></tr></thead>
      <tbody>@for (row of saved.lines; track row.accountCode) { <tr><td>{{ row.accountCode }} · {{ row.accountName }}</td><td>{{ row.debit }}</td><td>{{ row.credit }}</td></tr> }</tbody></table>
      @if (mayApprove()) {
        <label><input type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" /> I independently checked this exact opening manifest.</label>
        <button matButton type="button" [disabled]="busy() || !reviewed()" (click)="approve()">Approve exact opening balances</button>
      }
    }
    @if (mayPrepare()) {
      <form #entry="ngForm" (ngSubmit)="entry.valid && prepare()">
        <label>Opening evidence reference <input name="ref" [(ngModel)]="reference" (ngModelChange)="reviewed.set(false)" required maxlength="1000" /></label>
        <label>Opening evidence SHA-256 <input name="hash" [(ngModel)]="hash" (ngModelChange)="reviewed.set(false)" required maxlength="64" /></label>
        <table><caption>Manual native opening lines</caption><thead><tr><th>Account code</th><th>Debit</th><th>Credit</th></tr></thead>
        <tbody>@for (row of lines(); track $index) { <tr>
          <td><input aria-label="Opening account code" [name]="'code' + $index" [(ngModel)]="row.accountCode" (ngModelChange)="reviewed.set(false)" required maxlength="100" /></td>
          <td><input aria-label="Opening debit" [name]="'debit' + $index" [(ngModel)]="row.debit" (ngModelChange)="reviewed.set(false)" required /></td>
          <td><input aria-label="Opening credit" [name]="'credit' + $index" [(ngModel)]="row.credit" (ngModelChange)="reviewed.set(false)" required /></td>
          <td><button matButton type="button" [disabled]="lines().length <= 2" (click)="remove($index)">Remove opening row {{ $index + 1 }}</button></td>
        </tr> }</tbody></table>
        <button matButton type="button" [disabled]="lines().length >= 5000" (click)="add()">Add opening row</button>
        <label><input name="review" type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" /> I reviewed these exact opening amounts and evidence.</label>
        <button matButton type="submit" [disabled]="entry.invalid || busy() || !reviewed() || !valid()">Save native opening balances</button>
      </form>
    }
  </section>`,
})
export class NativeManualOpening {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativeOpeningSetup>();
  readonly snapshot = signal<ReturnType<typeof decodeOpeningBalance>>(null);
  readonly read = signal(false);
  readonly reviewed = signal(false);
  readonly busy = signal(false);
  readonly uncertain = signal(false);
  readonly error = signal('');
  readonly lines = signal([line(), line()]);
  reference = ''; hash = '';
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionService);
  private operation?: Subscription;
  private readonly scope = effect(() => {
    this.clientId(); this.setup(); this.session.invalidation();
    untracked(() => {
      this.operation?.unsubscribe(); this.snapshot.set(null); this.read.set(false); this.reviewed.set(false);
      this.busy.set(false); this.uncertain.set(false); this.error.set(''); this.reference = this.hash = ''; this.lines.set([line(), line()]);
    });
  });
  constructor() { inject(DestroyRef).onDestroy(() => this.operation?.unsubscribe()); }
  mayPrepare(): boolean { return this.read() && this.setup().canPrepare && !this.snapshot() && !this.uncertain(); }
  mayApprove(): boolean {
    const opening = this.snapshot(), actor = this.session.current()?.userId;
    return this.read() && this.setup().canApprove && !!opening && !!actor && !opening.approvedByUserId &&
      opening.createdByUserId !== actor && !this.uncertain();
  }
  valid(): boolean { return !!this.reference.trim() && this.reference.length <= 1000 && hex.test(this.hash.trim()) && balancedNativeOpening(this.lines()); }
  add(): void { if (this.lines().length < 5000) this.lines.update(rows => [...rows, line()]); this.reviewed.set(false); }
  remove(i: number): void { if (this.lines().length > 2) this.lines.update(rows => rows.filter((_, index) => index !== i)); this.reviewed.set(false); }
  private base(): string { return '/api/ui/accounting/clients/' + this.clientId() + '/operational-opening-balances'; }
  private current(client: string, setup: NativeOpeningSetup, generation: number): boolean {
    return client === this.clientId() && setup === this.setup() && generation === this.session.invalidation();
  }
  load(): void {
    if (this.busy() || !this.session.current()) return;
    const client = this.clientId(), setup = this.setup(), generation = this.session.invalidation();
    this.busy.set(true); this.read.set(false); this.reviewed.set(false); this.error.set(''); this.snapshot.set(null);
    this.operation = this.http.get<unknown>(this.base() + '/' + setup.period.id).pipe(timeout(15000)).subscribe({
      next: value => {
        if (!this.current(client, setup, generation)) return;
        this.busy.set(false);
        try {
          const opening = decodeOpeningBalance(value, client, setup.period);
          if (opening && (opening.periodRevision !== setup.period.revision || opening.openItems.length ||
              (opening.approvedAt !== null) !== (opening.approvedByUserId !== null) || opening.approvedByUserId === opening.createdByUserId))
            throw new Error('Invalid native opening');
          this.snapshot.set(opening); this.read.set(true);
          if (!this.uncertain() || opening?.approvedByUserId || opening && setup.canPrepare) this.uncertain.set(false);
        } catch { this.error.set('This opening could not be verified against the exact first native period.'); }
      },
      error: failure => { if (!this.current(client, setup, generation)) return; this.busy.set(false); this.error.set('Native opening is unavailable.'); if (failure.status === 401) this.session.clear(); },
    });
  }
  prepare(): void {
    if (this.busy() || !this.mayPrepare() || !this.reviewed() || !this.valid() || !this.session.current()) return;
    const p = this.setup().period;
    this.send('', { periodId: p.id, periodRevision: p.revision, asOfDate: p.start, currency: p.currency,
      evidenceReference: this.reference.trim(), evidenceSha256: this.hash.trim().toLowerCase(),
      lines: this.lines().map(l => ({ ...l, accountCode: l.accountCode.trim() })), openItems: [], reviewed: true });
  }
  approve(): void {
    const opening = this.snapshot();
    if (this.busy() || !opening || !this.mayApprove() || !this.reviewed()) return;
    this.send('/' + opening.id + '/approve', { periodRevision: opening.periodRevision, manifestSha256: opening.manifestSha256, reviewed: true });
  }
  private send(path: string, body: object): void {
    const client = this.clientId(), setup = this.setup(), generation = this.session.invalidation();
    this.busy.set(true); this.reviewed.set(false);
    this.operation = this.http.post<unknown>(this.base() + path, body, { observe: 'response' }).pipe(timeout(15000)).subscribe({
      next: response => {
        if (!this.current(client, setup, generation)) return;
        this.busy.set(false);
        const id = (response.body as { id?: unknown } | null)?.id;
        this.uncertain.set(path ? response.status !== 204 : typeof id !== 'string' || !guidPattern.test(id));
        this.load();
      },
      error: failure => {
        if (!this.current(client, setup, generation)) return;
        this.busy.set(false); this.uncertain.set(true); this.read.set(false);
        this.error.set('The command is unconfirmed. Refresh retained evidence; this command will not be retried automatically.');
        if (failure.status === 401) this.session.clear();
      },
    });
  }
}
