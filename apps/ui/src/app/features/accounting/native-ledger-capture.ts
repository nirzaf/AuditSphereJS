import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { SessionService } from '../../core/session';
import { guidPattern } from '../../core/contracts';
import { decodeNativeContext, decodeNativePreview, decodeNativeSource, NativePeriod, NativeSource, NativeSourceIntent } from './native-source-contracts';
import { decodeNativeLedgerPreview, decodeNativeLedgerSource, NativeLedgerIntent, NativeLedgerSource } from './native-ledger-source-contracts';

export interface NativeLedgerCaptureSetup { engagementId: string; canCapture: true; periods: unknown[] }
export function nativeLedgerCaptureSetup(raw: unknown): NativeLedgerCaptureSetup {
  const v = raw as Partial<NativeLedgerCaptureSetup> | null;
  if (!v || v.canCapture !== true || typeof v.engagementId !== 'string' || !guidPattern.test(v.engagementId) ||
      v.engagementId === '00000000-0000-0000-0000-000000000000' || !Array.isArray(v.periods) || v.periods.length !== 1) throw new Error('Native ledger capture authority unavailable');
  return { engagementId: v.engagementId, canCapture: true, periods: v.periods };
}
type Kind = 'TB' | 'GL';
type Proof = { kind: Kind; actor: string; client: string; engagement: string; period: string; requestId: string;
  identity: string; manifest: string; rows: string; dataset: string | null };
type Intent = { kind: Kind; body: NativeSourceIntent | NativeLedgerIntent; proof: Proof };
const digest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Unsupported capture response');
  return v as Record<string, unknown>;
};
export function verifyNativeCapture(raw: unknown, p: Proof) {
  const result = p.kind === 'TB' ? decodeNativeSource(raw, p.client) : decodeNativeLedgerSource(raw, p.client);
  if (result.engagementId !== p.engagement || result.periodId !== p.period ||
      result.sourceIdentityHash !== p.identity || result.manifestHash !== p.manifest || result.generatedRowsHash !== p.rows ||
      result.capturedByUserId !== p.actor || ('activityOnly' in result && result.activityOnly) ||
      ('trialBalanceDatasetId' in result && result.trialBalanceDatasetId !== p.dataset)) throw new Error('Retained capture does not match its proof');
  return result;
}

@Component({
  selector: 'audit-native-ledger-capture', imports: [FormsModule, RouterLink, MatButtonModule],
  template: `<section class="panel" aria-label="Native ledger capture">
    <h4>Native ledger source capture</h4>
    <p>Capture the authorized native period ledger without book inference or external intake. Sealing a source does not accept it for an audit.</p>
    <p>Exact engagement {{ setup().engagementId }}</p>
    @if (message()) { <p role="status">{{ message() }}</p> }
    @if (pending()) {
      <p role="alert">The previous seal remains unresolved. It will not be resent.</p>
      <button matButton type="button" (click)="recover()" [disabled]="busy()">Look up exact capture receipt</button>
    }
    <button matButton type="button" (click)="periods()" [disabled]="busy() || !!pending()">Read eligible native periods</button>
    <label>Native capture period <select [ngModel]="periodId" (ngModelChange)="periodId = $event; invalidate()" [disabled]="busy() || !!pending()">
      <option value="">Select the exact period</option>
      @for (period of available(); track period.id) { <option [value]="period.id">{{ period.code }} · {{ period.currency }}</option> }
    </select></label>
    <label>Capture date <input type="date" [ngModel]="cutoff" (ngModelChange)="cutoff = $event; invalidate()" [disabled]="busy() || !!pending()" /></label>
    <label>Legal entity key <input [ngModel]="entity" (ngModelChange)="entity = $event; invalidate()" maxlength="200" [disabled]="busy() || !!pending()" /></label>
    <label>Capture evidence reference <textarea [ngModel]="evidence" (ngModelChange)="evidence = $event; invalidate()" maxlength="2000" [disabled]="busy() || !!pending()"></textarea></label>
    <label><input type="checkbox" [ngModel]="periodReview" (ngModelChange)="periodReview = $event; invalidate()" [disabled]="busy() || !!pending()" /> I reviewed the whole native period ledger without a separate book.</label>
    <button matButton type="button" (click)="preview('TB')" [disabled]="busy() || !!pending() || !periodReview">Preview native trial balance</button>
    <label>Exact retained TB dataset ID <input [ngModel]="dataset" (ngModelChange)="dataset = $event; invalidate()" [disabled]="busy() || !!pending()" /></label>
    <button matButton type="button" (click)="preview('GL')" [disabled]="busy() || !!pending() || !periodReview">Preview native general ledger</button>
    @if (intent(); as exact) {
      <section aria-label="Exact native ledger capture proof">
        <p>{{ exact.proof.kind }} · period {{ exact.proof.period }} · manifest {{ exact.proof.manifest }} · rows {{ exact.proof.rows }}</p>
        <p>{{ previewSummary() }}</p>
        <label><input type="checkbox" [ngModel]="reviewed()" (ngModelChange)="reviewed.set($event)" [disabled]="busy()" /> I verified this exact capture and its retained proof.</label>
        <button matButton="filled" type="button" (click)="seal()" [disabled]="busy() || !!pending() || !reviewed()">Seal {{ exact.proof.kind }} source</button>
      </section>
    }
    @if (trial(); as result) { <p>Sealed native TB dataset <code>{{ result.datasetId }}</code>
      <a [routerLink]="['/app/accounting/clients', clientId(), 'native-sources', result.datasetId]">Read retained TB source and artifact</a></p> }
    @if (ledger(); as result) { <p>Sealed native GL batch <code>{{ result.importBatchId }}</code>
      <a [routerLink]="['/app/accounting/clients', clientId(), 'native-gl-sources', result.importBatchId]">Read retained GL source and artifact</a></p> }
  </section>`,
})
export class NativeLedgerCapture {
  readonly clientId = input.required<string>();
  readonly setup = input.required<NativeLedgerCaptureSetup>();
  readonly available = signal<NativePeriod[]>([]);
  readonly pending = signal<Proof | null>(null);
  readonly intent = signal<Intent | null>(null);
  readonly busy = signal(false);
  readonly reviewed = signal(false);
  readonly message = signal('');
  readonly previewSummary = signal('');
  readonly trial = signal<NativeSource | null>(null);
  readonly ledger = signal<NativeLedgerSource | null>(null);
  periodId = ''; entity = ''; evidence = ''; cutoff = ''; dataset = ''; periodReview = false;
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private generation = 0;
  constructor() {
    inject(DestroyRef).onDestroy(() => { this.generation++; });
    effect(() => {
      const client = this.clientId(), engagement = this.setup().engagementId, actor = this.session.current()?.userId;
      this.session.invalidation();
      untracked(() => {
        this.generation++; this.available.set([]); this.busy.set(false); this.message.set(''); this.invalidate();
        this.trial.set(null); this.ledger.set(null); this.periodId = ''; this.entity = ''; this.evidence = ''; this.cutoff = ''; this.dataset = '';
        this.periodReview = false; this.pending.set(this.restore(actor, client, engagement));
      });
    });
  }
  invalidate() { this.intent.set(null); this.reviewed.set(false); this.previewSummary.set(''); }
  private base() { return '/api/ui/accounting/clients/' + this.clientId(); }
  private path(kind: Kind) { return this.base() + (kind === 'TB' ? '/native-tb-sources' : '/native-gl-sources'); }
  private owner() {
    const actor = this.session.current()?.userId, client = this.clientId(), engagement = this.setup().engagementId;
    const epoch = this.session.invalidation(), generation = this.generation;
    return { actor, client, engagement, current: () => actor === this.session.current()?.userId && client === this.clientId() &&
      engagement === this.setup().engagementId && epoch === this.session.invalidation() && generation === this.generation };
  }
  async periods() {
    const o = this.owner();
    await this.run(async () => {
      const response = await this.api.get(this.base(), raw => {
        const state = obj(raw), rights = nativeLedgerCaptureSetup(obj(state['nativeBookkeepingSetup'])['ledgerCapture']);
        if (rights.engagementId !== o.engagement) throw new Error('Capture scope changed');
        return decodeNativeContext({ ...state, periods: rights.periods, hasMorePeriods: false }, o.client);
      });
      if (o.current()) { this.available.set(response.periods); this.periodId = ''; this.invalidate(); }
    });
  }
  async preview(kind: Kind) {
    const o = this.owner(), evidence = this.evidence.trim(), entity = this.entity.trim(), date = this.cutoff;
    const period = this.available().find(row => row.id === this.periodId);
    if (!o.actor || !this.periodReview || !evidence || evidence.length > 2000 || this.busy() || this.pending()) return;
    this.invalidate();
    await this.run(async () => {
      const requestId = crypto.randomUUID();
      if (kind === 'TB') {
        if (!period || !entity || entity.length > 200 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < period.start || date > period.end)
          throw new Error('Select exact period, date and legal entity key');
        const body: NativeSourceIntent = { requestId, clientId: o.client, engagementId: o.engagement, periodId: period.id,
          expectedPeriodRevision: period.revision, asOfDate: date, legalEntityKey: entity, evidenceReference: evidence, allowActivityOnly: false, reviewBasis: '' };
        const response = await this.api.command(this.path(kind) + '/preview', { ...body, reviewBasis: null, periodLedgerReviewed: true, reviewed: false });
        if (!o.current()) return;
        if (!response.ok) throw new Error(response.message);
        const v = decodeNativePreview(response.value, period, body);
        body.reviewBasis = v.reviewBasis;
        this.intent.set({ kind, body, proof: { kind, actor: o.actor!, client: o.client, engagement: o.engagement, period: period.id,
          requestId, identity: v.sourceIdentityHash, manifest: v.manifestHash, rows: v.generatedRowsHash, dataset: null } });
        this.previewSummary.set(v.rowCount + ' retained trial balance rows · posting snapshot ' + v.postingSequence);
      } else {
        const dataset = this.dataset.trim();
        if (!guidPattern.test(dataset)) throw new Error('Enter the exact retained TB dataset ID');
        const tb = await this.api.get(this.path('TB') + '/' + dataset, raw => decodeNativeSource(raw, o.client, dataset));
        if (!o.current()) return;
        if (tb.engagementId !== o.engagement || !tb.isCurrent || tb.activityOnly) throw new Error('Current full native TB proof required');
        const body: NativeLedgerIntent = { requestId, clientId: o.client, engagementId: o.engagement, trialBalanceDatasetId: dataset,
          expectedTrialBalanceSourceHash: tb.sourceIdentityHash, evidenceReference: evidence, reviewBasis: '' };
        const response = await this.api.command(this.path(kind) + '/preview', { ...body, reviewBasis: null, periodLedgerReviewed: true, reviewed: false });
        if (!o.current()) return;
        if (!response.ok) throw new Error(response.message);
        const v = decodeNativeLedgerPreview(response.value, tb);
        body.reviewBasis = v.reviewBasis;
        this.intent.set({ kind, body, proof: { kind, actor: o.actor!, client: o.client, engagement: o.engagement, period: tb.periodId,
          requestId, identity: v.sourceIdentityHash, manifest: v.manifestHash, rows: v.generatedRowsHash, dataset } });
        this.previewSummary.set(v.lineCount + ' retained GL lines · posting snapshot ' + v.postingSequence);
      }
    });
  }
  async seal() {
    const o = this.owner(), intent = this.intent();
    if (!o.actor || !intent || !this.reviewed() || !this.periodReview || this.busy() || this.pending()) return;
    const p = intent.proof;
    try {
      const key = this.key(p.actor, p.client, p.engagement);
      if (sessionStorage.getItem(key)) throw new Error();
      sessionStorage.setItem(key, JSON.stringify(p));
      if (this.restore(p.actor, p.client, p.engagement)?.requestId !== p.requestId) throw new Error();
    } catch { this.message.set('The recovery reference could not be saved. Nothing was sealed.'); return; }
    this.pending.set(p); this.invalidate();
    await this.run(async () => {
      const response = await this.api.command(this.path(p.kind) + '/seal', { ...intent.body, periodLedgerReviewed: true, reviewed: true });
      if (!o.current()) return;
      if (!response.ok) { this.message.set(response.message + ' Check the exact capture receipt; the seal is not resent.'); return; }
      this.accept(verifyNativeCapture(response.value, p), p);
    }, true);
  }
  async recover() {
    const o = this.owner(), p = this.pending();
    if (!p || p.actor !== o.actor || p.client !== o.client || p.engagement !== o.engagement) return;
    await this.run(async () => {
      const result = await this.api.get(this.base() + '/native-ledger-capture-requests/' + p.requestId + '?kind=' + p.kind, raw => {
        const value = obj(raw);
        if (value['found'] !== true) throw new Error('No exact receipt is visible. The original request remains locked.');
        const receipt = obj(value['receipt']);
        return verifyNativeCapture(receipt['value'] ?? receipt, p);
      });
      if (o.current()) this.accept(result, p);
    }, true);
  }
  private accept(result: NativeSource | NativeLedgerSource, p: Proof) {
    sessionStorage.removeItem(this.key(p.actor, p.client, p.engagement)); this.pending.set(null);
    if ('datasetId' in result) { this.trial.set(result); this.dataset = result.datasetId; } else this.ledger.set(result);
    this.message.set('Exact retained ' + p.kind + ' source verified. Sealing is not audit acceptance.');
  }
  private async run(fn: () => Promise<void>, pendingAllowed = false) {
    const o = this.owner();
    if (!o.actor || this.busy() || (!pendingAllowed && this.pending())) return;
    this.busy.set(true); this.message.set('');
    try { await fn(); } catch (error) { if (o.current()) this.message.set(error instanceof Error ? error.message : 'Exact ledger capture could not be verified.'); }
    finally { if (o.current()) this.busy.set(false); }
  }
  private key(actor: string, client: string, engagement: string) { return 'auditsphere.native-ledger-capture.v1:' + actor + ':' + client + ':' + engagement; }
  private restore(actor: string | undefined, client: string, engagement: string): Proof | null {
    try {
      if (!actor) return null;
      const saved = sessionStorage.getItem(this.key(actor, client, engagement));
      if (!saved) return null;
      const p = obj(JSON.parse(saved));
      if (p['actor'] !== actor || p['client'] !== client || p['engagement'] !== engagement ||
          typeof p['requestId'] !== 'string' || !guidPattern.test(p['requestId']) || typeof p['period'] !== 'string' || !guidPattern.test(p['period']) ||
          !digest(p['identity']) || !digest(p['manifest']) || !digest(p['rows']) ||
          (p['kind'] === 'TB' ? p['dataset'] !== null : p['kind'] !== 'GL' || typeof p['dataset'] !== 'string' || !guidPattern.test(p['dataset']))) return null;
      return p as unknown as Proof;
    } catch { return null; }
  }
}
