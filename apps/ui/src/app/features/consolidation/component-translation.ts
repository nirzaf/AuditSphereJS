import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Api, CommandState } from '../../core/api';
import { arr, bool, date, dec, guid, instant, nat, nullable, obj, oneOf, sha256, str, text } from '../../core/decode';
import type { ConsolidationComponent, ScopeWorkspace } from './scope-contracts';

const purpose = oneOf('CLOSING', 'HISTORICAL', 'AVERAGE');
const basis = { scopeId: guid, componentId: guid, groupRevision: nat, packDigest: sha256, fromCurrency: str(3), toCurrency: str(3) };
const source = { id: guid, taxonomyCode: str(100), amount: dec, sourceLineReference: str(200), purpose };
const rate = { purpose: oneOf('CLOSING', 'HISTORICAL', 'AVERAGE', 'TRANSACTION'), rateDate: date, rate: dec };
const carried = { functional: dec, translated: dec };
const optional = <T>(decode: (v: unknown, path: string) => T) => (v: unknown, path: string) => v === undefined ? null : decode(v, path);
const draft = obj({ ...basis, status: oneOf('DRAFT'), lines: arr(obj({ ...source, section: text }), 500), rates: arr(obj(rate), 1000),
  opening: nullable(obj({ reserve: dec, closingDate: date, closingRate: dec, result: obj(carried),
    equity: arr(obj({ ...carried, taxonomyCode: str(100), section: text }), 500) })) });
const openingChoice = obj({ resultLineId: optional(guid), ociLineId: optional(guid), evidence: str(2000) });
const openingSource = obj({ scopeId: guid, componentId: guid, digest: sha256, closingReserve: dec });
const result = obj({ ...basis, version: oneOf('INITIAL_EXTERNAL_TRANSLATION_V1', 'ZERO_OPENING_TRANSLATION_V1', 'CARRIED_OPENING_TRANSLATION_V1'), closingRate: dec, closingDate: date,
  openingSource: optional(openingSource), openingRunHash: optional(sha256),
  openingChoice: optional(openingChoice), openingDifference: optional(dec),
  policyId: guid, setId: guid, equityDifference: dec, profitDifference: dec, openingReserve: dec, reserveMovement: dec,
  closingReserve: dec, translatedTotal: dec, functionalTotal: dec,
  lines: arr(obj({ ...source, ...rate, purpose: oneOf('CLOSING', 'HISTORICAL', 'AVERAGE', 'TRANSACTION', 'OPENING'), section: text,
    openingAmount: optional(dec), openingTranslated: optional(dec), movement: optional(dec), observationId: guid, evidence: nullable(str(2000)),
    translated: dec, atClosing: dec, difference: dec }), 500) });
const preview = obj({ status: oneOf('PREVIEW'), digest: sha256, result });
const retained = obj({ status: oneOf('SUBMITTED', 'APPROVED'), digest: sha256, result, canApprove: bool,
  createdByUserId: guid, createdAt: instant, approvedByUserId: nullable(guid), approvedAt: nullable(instant) });
type Draft = ReturnType<typeof draft>;
type Receipt = ReturnType<typeof preview> | ReturnType<typeof retained>;
type Selection = { rateKey: string; evidence: string };
const zero = '0.000000';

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
  readonly placement = signal({ resultLineId: '', ociLineId: '', evidence: '' });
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
      // With a carried reserve, an equity line needs a rate only when it changed in this period.
      if (data.opening && line.purpose === 'HISTORICAL' && !choice?.rateKey && !choice?.evidence.trim()) continue;
      const selectedRate = this.rates()[line.purpose].find(rate => rate.purpose + '/' + rate.rateDate === choice?.rateKey);
      if (!selectedRate || !choice?.evidence.trim()) return null;
      selected.push({ lineId: line.id, rateDate: selectedRate.rateDate, evidence: choice.evidence.trim(),
        ...(selectedRate.purpose === 'TRANSACTION' && { purpose: selectedRate.purpose }) });
    }
    return selected;
  });

  // The equity lines that can hold last year's result, and whether each kind of result exists.
  readonly opening = computed(() => {
    const data = this.workspace.data();
    if (data?.status !== 'DRAFT' || !data.opening) return null;
    const { opening } = data;
    const held = (row: { functional: string; translated: string }) => row.functional !== zero || row.translated !== zero;
    return { ...opening, lines: data.lines.filter(l => l.section === 'EQUITY'), hasResult: held(opening.result),
      hasOci: opening.equity.some(e => e.section === 'OCI' && held(e)) };
  });
  readonly placed = computed(() => {
    const opening = this.opening(), { resultLineId, ociLineId, evidence } = this.placement();
    if (!opening || (opening.hasResult && !resultLineId) || !evidence.trim()) return null;
    return { ...(resultLineId && { resultLineId }), ...(ociLineId && { ociLineId }), evidence: evidence.trim() };
  });
  readonly ready = computed(() => !!this.selections() && (!this.opening() || !!this.placed()));

  private check(data: Draft | ReturnType<typeof result>) {
    if ('version' in data && ((data.openingReserve !== zero) !== (data.version === 'CARRIED_OPENING_TRANSLATION_V1') ||
        (data.version === 'CARRIED_OPENING_TRANSLATION_V1' && (!data.openingSource || !data.openingChoice)) ||
        data.openingRunHash !== (this.scope().openingRunHash ?? null) ||
        (data.openingSource && (!data.openingRunHash || data.openingSource.scopeId !== this.scope().priorScopeVersionId ||
          data.openingSource.componentId === data.componentId || data.openingSource.closingReserve !== data.openingReserve)) ||
        (data.version !== 'INITIAL_EXTERNAL_TRANSLATION_V1') !== !!data.openingRunHash))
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
    this.changedInput();
  }

  place(key: 'resultLineId' | 'ociLineId' | 'evidence', value: string) {
    this.placement.update(all => ({ ...all, [key]: value }));
    this.changedInput();
  }

  private changedInput() {
    this.estimate.set(null);
    this.acknowledged.set('');
    this.cmd.message.set('');
  }

  private request(data: Draft) {
    return { expectedGroupRevision: data.groupRevision, expectedPackDigest: data.packDigest, selections: this.selections(),
      ...(this.opening() && { opening: this.placed() }) };
  }

  async calculate(data: Draft) {
    if (!this.canPrepare() || this.locked() || !this.ready() || data !== this.workspace.data()) return;
    this.estimate.set(null);
    this.acknowledged.set('');
    const choices = this.choices(), placement = this.placement();
    await this.cmd.run<unknown>(this.url() + '/preview', this.request(data), '', raw => {
      if (this.destroy.destroyed || data !== this.workspace.data() || choices !== this.choices() || placement !== this.placement()) return;
      try {
        const response = preview(raw, 'preview');
        this.check(response.result);
        if (response.result.openingRunHash && !response.result.openingSource) throw new Error('Missing opening source.');
        const lines = response.result.lines;
        if (lines.length !== data.lines.length || data.lines.some((line, i) => {
          const actual = lines[i], choice = choices[line.id];
          return !actual || actual.id !== line.id || actual.amount !== line.amount || actual.taxonomyCode !== line.taxonomyCode ||
            actual.sourceLineReference !== line.sourceLineReference ||
            (actual.purpose === 'OPENING' ? !data.opening || line.purpose !== 'HISTORICAL' || !!choice?.rateKey || actual.evidence !== null :
            !this.rates()[line.purpose].some(rate => rate.purpose === actual.purpose && rate.rateDate === actual.rateDate && rate.rate === actual.rate) ||
            (line.purpose !== 'CLOSING' && (choice?.rateKey !== actual.purpose + '/' + actual.rateDate || choice.evidence.trim() !== actual.evidence)));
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
    if (data.status === 'DRAFT' && (!this.canPrepare() || !this.ready() || row.status !== 'PREVIEW')) return;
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
