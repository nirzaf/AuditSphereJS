import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api, CommandState } from '../../core/api';
import { arr, bool, date, dec, guid, instant, nat, nullable, obj, oneOf, sha256, str, text } from '../../core/decode';
import type { ConsolidationComponent, ScopeWorkspace } from './scope-contracts';

const purpose = oneOf('CLOSING', 'HISTORICAL', 'AVERAGE');
const basis = { scopeId: guid, componentId: guid, groupRevision: nat, packDigest: sha256, fromCurrency: str(3), toCurrency: str(3) };
const source = { id: guid, taxonomyCode: str(100), amount: dec, sourceLineReference: str(200), purpose };
const rate = { purpose: oneOf('CLOSING', 'HISTORICAL', 'AVERAGE', 'TRANSACTION'), rateDate: date, rate: dec };
const draft = obj({ ...basis, status: oneOf('DRAFT'), lines: arr(obj(source), 500), rates: arr(obj(rate), 1000) });
const openingSource = obj({ scopeId: guid, componentId: guid, digest: sha256, closingReserve: dec });
const result = obj({ ...basis, version: oneOf('INITIAL_EXTERNAL_TRANSLATION_V1', 'ZERO_OPENING_TRANSLATION_V1'), closingRate: dec, closingDate: date,
  openingSource: (v: unknown, path: string) => v === undefined ? null : openingSource(v, path),
  openingRunHash: (v: unknown, path: string) => v === undefined ? null : sha256(v, path),
  policyId: guid, setId: guid, equityDifference: dec, profitDifference: dec, openingReserve: dec, reserveMovement: dec,
  closingReserve: dec, translatedTotal: dec, functionalTotal: dec,
  lines: arr(obj({ ...source, ...rate, section: text, observationId: guid, evidence: nullable(str(2000)),
    translated: dec, atClosing: dec, difference: dec }), 500) });
const preview = obj({ status: oneOf('PREVIEW'), digest: sha256, result });
const retained = obj({ status: oneOf('SUBMITTED', 'APPROVED'), digest: sha256, result, canApprove: bool,
  createdByUserId: guid, createdAt: instant, approvedByUserId: nullable(guid), approvedAt: nullable(instant) });
type Draft = ReturnType<typeof draft>;
type Receipt = ReturnType<typeof preview> | ReturnType<typeof retained>;
type Selection = { rateKey: string; evidence: string };

@Component({
  selector: 'audit-component-translation',
  imports: [MatButtonModule],
  templateUrl: './component-translation.html',
  styles: [`
    :host { display: block; min-width: 0; max-width: 100%; }
    .rates { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; }
    fieldset, label, select, textarea { min-width: 0; max-width: 100%; }
    select, textarea { display: block; width: 100%; box-sizing: border-box; }
    .scroll { overflow-x: auto; }
    code, td, legend { overflow-wrap: anywhere; }
  `],
})
export class ComponentTranslation {
  private readonly api = inject(Api);
  private readonly destroy = inject(DestroyRef);
  readonly scope = input.required<ScopeWorkspace['scope']>();
  readonly pin = input.required<ConsolidationComponent>();
  readonly canPrepare = input.required<boolean>();
  readonly blocked = input.required<boolean>();
  readonly changed = output<void>();
  readonly cmd = new CommandState(this.api);
  private readonly url = computed(() => `/api/ui/consolidation/scopes/${this.scope().id}/components/${this.pin().id}/translation`);
  readonly workspace = this.api.resource(() => this.url() + '/workspace', (raw, path) => {
    const data = obj({ status: text })(raw, path).status === 'DRAFT' ? draft(raw, path) : retained(raw, path);
    this.check(data.status === 'DRAFT' ? data : data.result);
    if (data.status !== 'DRAFT' && (data.status === 'APPROVED' ?
      !data.approvedAt || !data.approvedByUserId || data.canApprove || data.approvedByUserId === data.createdByUserId :
      data.approvedAt || data.approvedByUserId)) throw new Error('Inconsistent review state.');
    return data;
  }, 'Translation inputs are unavailable. Check the approved pack, taxonomy and rate set.');
  readonly choices = signal<Record<string, Selection>>({});
  readonly estimate = signal<ReturnType<typeof preview> | null>(null);
  readonly acknowledged = signal('');
  readonly receipt = computed(() => {
    const data = this.workspace.data();
    return data?.status === 'DRAFT' ? this.estimate() : data;
  });
  readonly locked = computed(() => this.blocked() || this.cmd.busy() || this.cmd.uncertain());
  readonly rates = computed(() => {
    const data = this.workspace.data();
    const rates = data?.status === 'DRAFT' ? data.rates : [];
    return { CLOSING: rates.filter(r => r.purpose === 'CLOSING'), AVERAGE: rates.filter(r => r.purpose === 'AVERAGE' || r.purpose === 'TRANSACTION'),
      HISTORICAL: rates.filter(r => r.purpose === 'HISTORICAL') };
  });
  readonly selections = computed(() => {
    const data = this.workspace.data();
    if (data?.status !== 'DRAFT') return null;
    const selected = [];
    for (const line of data.lines) {
      if (line.purpose === 'CLOSING') continue;
      const choice = this.choices()[line.id];
      const selectedRate = this.rates()[line.purpose].find(rate => rate.purpose + '/' + rate.rateDate === choice?.rateKey);
      if (!selectedRate || !choice?.evidence.trim()) return null;
      selected.push({ lineId: line.id, rateDate: selectedRate.rateDate, evidence: choice.evidence.trim(),
        ...(selectedRate.purpose === 'TRANSACTION' && { purpose: selectedRate.purpose }) });
    }
    return selected;
  });

  private check(data: Draft | ReturnType<typeof result>) {
    if ('version' in data && (data.openingReserve !== '0.000000' ||
        data.openingRunHash !== (this.scope().openingRunHash ?? null) ||
        (data.openingSource && (!data.openingRunHash || data.openingSource.scopeId !== this.scope().priorScopeVersionId ||
          data.openingSource.componentId === data.componentId || data.openingSource.closingReserve !== data.openingReserve)) ||
        (data.version === 'ZERO_OPENING_TRANSLATION_V1') !== !!data.openingRunHash))
      throw new Error('Translation opening mismatch.');
    if (data.scopeId !== this.scope().id || data.componentId !== this.pin().id ||
      data.packDigest !== this.pin().packageHash || data.groupRevision !== this.scope().groupRevision ||
      data.fromCurrency !== this.pin().currency || data.toCurrency !== this.scope().reportingCurrency ||
      !data.lines.length || new Set(data.lines.map(l => l.id)).size !== data.lines.length)
      throw new Error('Translation source mismatch.');
  }

  edit(id: string, key: keyof Selection, value: string) {
    const current = this.choices()[id] ?? { rateKey: '', evidence: '' };
    this.choices.update(all => ({ ...all, [id]: { ...current, [key]: value } }));
    this.estimate.set(null);
    this.acknowledged.set('');
    this.cmd.message.set('');
  }

  private request(data: Draft) {
    return { expectedGroupRevision: data.groupRevision, expectedPackDigest: data.packDigest, selections: this.selections() };
  }

  async calculate(data: Draft) {
    if (!this.canPrepare() || this.locked() || !this.selections() || data !== this.workspace.data()) return;
    this.estimate.set(null);
    this.acknowledged.set('');
    const choices = this.choices();
    await this.cmd.run<unknown>(this.url() + '/preview', this.request(data), '', raw => {
      if (this.destroy.destroyed || data !== this.workspace.data() || choices !== this.choices()) return;
      try {
        const response = preview(raw, 'preview');
        this.check(response.result);
        if (response.result.openingRunHash && !response.result.openingSource) throw new Error('Missing opening source.');
        const lines = response.result.lines;
        if (lines.length !== data.lines.length || data.lines.some((line, i) => {
          const actual = lines[i], choice = choices[line.id];
          return !actual || actual.id !== line.id || actual.amount !== line.amount || actual.taxonomyCode !== line.taxonomyCode ||
            actual.sourceLineReference !== line.sourceLineReference ||
            !this.rates()[line.purpose].some(rate => rate.purpose === actual.purpose && rate.rateDate === actual.rateDate && rate.rate === actual.rate) ||
            (line.purpose !== 'CLOSING' && (choice?.rateKey !== actual.purpose + '/' + actual.rateDate || choice.evidence.trim() !== actual.evidence));
        })) throw new Error('Translation lines changed.');
        this.estimate.set(response);
      } catch {
        this.cmd.failed.set(true);
        this.cmd.message.set('The preview did not match this component. Reload before continuing.');
      }
    });
  }

  async confirm(row: Receipt) {
    const data = this.workspace.data();
    if (this.locked() || !data || row !== this.receipt() || this.acknowledged() !== row.digest) return;
    const decision = { expectedDigest: row.digest, reviewed: true };
    if (data.status !== 'DRAFT' && (data.status !== 'SUBMITTED' || !data.canApprove)) return;
    if (data.status === 'DRAFT' && (!this.canPrepare() || !this.selections() || row.status !== 'PREVIEW')) return;
    this.acknowledged.set('');
    await this.cmd.run<unknown>(this.url() + (data.status === 'DRAFT' ? '' : '/approve'),
      data.status === 'DRAFT' ? { ...this.request(data), ...decision } : decision, '', digest => {
        if (this.destroy.destroyed || data !== this.workspace.data()) return;
        if (digest !== row.digest) {
          this.cmd.uncertain.set(true);
          this.cmd.message.set('Receipt mismatch. Reload the saved translation to confirm its status.');
          return;
        }
        this.changed.emit();
      });
  }
}
