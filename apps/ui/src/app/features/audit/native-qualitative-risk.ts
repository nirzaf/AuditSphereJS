import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Api } from '../../core/api';
import { guid, obj, oneOf, str } from '../../core/decode';
import { SessionService } from '../../core/session';
import { SHARED } from '../../core/ui';
import { decodeQualitativeLookup, decodeQualitativePreview, decodeQualitativeRisks, matches, minimumOwnerRank, riskFields,
  type RiskAction, type RiskItem, type RiskReceipt } from './native-qualitative-risk-contracts';

const createAck = obj({ riskId: guid, area: str(200), assertion: str(100), significanceDecision: oneOf('NORMAL','SIGNIFICANT'),
  severity: oneOf('Normal','Significant'), status: oneOf('IDENTIFIED') });
type Preview = ReturnType<typeof decodeQualitativePreview>;
type Review = { preview: Preview; scope: string; actorId: string };
const actions = { CREATE: 'Identify risk', BAND: 'Assess qualitative band', OWNER: 'Assign owner', PARTNER_REVIEW: 'Record Partner review' };
const suffixes = { BAND: 'band', OWNER: 'owner', PARTNER_REVIEW: 'partner-review' };

@Component({selector: 'audit-native-qualitative-risk', imports: [RouterLink, FormsModule, MatButtonModule, ...SHARED],
  templateUrl: './native-qualitative-risk.html'})
export class NativeQualitativeRisk {
  private readonly api = inject(Api);
  private readonly session = inject(SessionService);
  private readonly params = toSignal(inject(ActivatedRoute).paramMap);
  readonly engagementId = computed(() => {
    try { return guid(this.params()?.get('id'), 'engagementId'); } catch { return null; }
  });
  private readonly scope = computed(() => {
    const id = this.engagementId(), actor = this.session.staffScopeKey();
    return id && actor ? JSON.stringify([id,actor]) : null;
  });
  private readonly base = () => '/api/ui/engagements/' + this.engagementId() + '/qualitative-risks';
  readonly page = this.api.resource(() => this.scope() ? this.base() : null, (v,p) => {
    const page = decodeQualitativeRisks(v,p);
    if (page.engagementId !== this.engagementId()) throw new Error('Qualitative register differs from route');
    return page;
  });
  readonly selection = signal<{ action: RiskAction; riskId: string | null } | null>(null);
  readonly selected = computed(() => this.page.data()?.items.find(i => i.riskId === this.selection()?.riskId));
  readonly owners = computed(() => {
    const band = this.selected()?.assessment?.band;
    return band ? this.page.data()?.owners.filter(o => o.rank >= minimumOwnerRank(band)) ?? [] : [];
  });
  readonly review = signal<Review | null>(null);
  readonly pending = signal<Review | null>(null);
  readonly busy = signal(false);
  readonly reviewed = signal(false);
  readonly notice = signal('');
  readonly label = actions;
  fields = this.emptyFields();
  private emptyFields() {
    return {area:'',assertion:'',description:'',drivers:'',significance:'',response:'',likelihood:0,magnitude:0,
      fraud:'',criticalEstimate:'',rationale:'',ownerUserId:'',note:''};
  }
  constructor() {
    effect(() => {
      this.scope();
      untracked(() => {
        this.selection.set(null); this.invalidate(); this.pending.set(null); this.fields = this.emptyFields();
        this.notice.set(''); this.busy.set(false);
      });
    });
    effect(() => {
      if (this.page.error()) untracked(() => this.invalidate());
    });
  }
  private invalidate(): void { this.review.set(null); this.reviewed.set(false); }
  select(action: RiskAction, riskId: string | null = null): void {
    if (!this.scope() || this.pending() || this.busy()) return;
    this.fields = this.emptyFields(); this.selection.set({action,riskId}); this.invalidate(); this.notice.set('');
  }
  changed(): void { this.invalidate(); }
  refresh(): void { if (!this.busy()) { this.invalidate(); this.page.reload(); } }
  private fieldsFor(action: RiskAction): object {
    const f = this.fields;
    return riskFields(action)(action === 'CREATE' ? {area:f.area.trim(),assertion:f.assertion.trim(),description:f.description.trim(),
      drivers:f.drivers.trim(),significance:f.significance,response:f.response.trim()} :
      action === 'BAND' ? {likelihood:f.likelihood,magnitude:f.magnitude,
        fraud:f.fraud === '' ? null : f.fraud === 'yes',criticalEstimate:f.criticalEstimate === '' ? null : f.criticalEstimate === 'yes',rationale:f.rationale.trim()} :
      action === 'OWNER' ? {ownerUserId:f.ownerUserId} : {note:f.note.trim()}, 'fields');
  }
  private allowed(action: RiskAction, row: RiskItem | undefined): boolean {
    if (!this.page.data() || this.page.error() || this.page.loading()) return false;
    return action === 'CREATE' ? this.page.data()!.canCreate :
      !!row && (action === 'BAND' ? row.canAssess : action === 'OWNER' ? row.canAssign : row.canClear);
  }
  async preview(): Promise<void> {
    const picked = this.selection(), row = this.selected(), scope = this.scope(), actor = this.session.current()?.userId;
    if (!picked || !scope || !actor || this.busy() || this.pending() || !this.allowed(picked.action,row)) return;
    this.invalidate();
    let fields: object;
    try { fields = this.fieldsFor(picked.action); } catch { this.notice.set('Complete each field before reviewing.'); return; }
    if (picked.action === 'OWNER' && !this.owners().some(o => o.userId === this.fields.ownerUserId)) return;
    const body = {requestId:crypto.randomUUID(),riskId:picked.riskId,action:picked.action,expectedRevision:row?.revision ?? '0',fields};
    this.busy.set(true); this.notice.set('');
    try {
      const r = await this.api.command(this.base() + '/preview',body);
      if (this.scope() !== scope) return;
      if (!r.ok) { this.notice.set(r.message); return; }
      const p = decodeQualitativePreview(r.value,'preview');
      if (p.engagementId !== this.engagementId() || p.requestId !== body.requestId || p.action !== body.action ||
          p.riskId !== body.riskId || p.expectedRevision !== body.expectedRevision || !matches(p.fields as object,fields) ||
          p.resultFacts.assessment && p.action === 'BAND' && p.resultFacts.assessment.assessedByUserId !== actor ||
          p.resultFacts.clearance && p.action === 'PARTNER_REVIEW' && p.resultFacts.clearance.partnerUserId !== actor)
        throw new Error('Different reviewed command');
      this.review.set({preview:p,scope,actorId:actor});
    } catch {
      if (this.scope() === scope) this.notice.set('The preview could not be verified. Nothing was sent to record the change.');
    } finally { if (this.scope() === scope) this.busy.set(false); }
  }
  async execute(): Promise<void> {
    const review = this.review();
    if (!review || review.scope !== this.scope() || !this.reviewed() || this.busy() || this.pending()) return;
    const p = review.preview, row = this.selected();
    if (!this.allowed(p.action,row) || (row?.revision ?? '0') !== p.expectedRevision || (row?.riskId ?? null) !== p.riskId) {
      this.invalidate(); return;
    }
    try {
      if (!matches(p.fields as object,this.fieldsFor(p.action))) { this.invalidate(); return; }
    } catch { this.invalidate(); return; }
    const url = p.action === 'CREATE' ? '/api/ui/engagements/' + p.engagementId + '/audit-plan/risks' :
      '/api/ui/risks/' + p.riskId + '/' + suffixes[p.action];
    this.pending.set(review); this.invalidate(); this.busy.set(true);
    try {
      const result = await this.api.command(url,{...(p.fields as object),reviewed:true,requestId:p.requestId,
        expectedRevision:p.expectedRevision,expectedRequestHash:p.requestHash,reviewBasis:p.reviewBasis});
      if (this.scope() !== review.scope) return;
      if (!result.ok) {
        if (!result.unknown && result.code !== 'idempotency.conflict') { this.pending.set(null); this.refreshAfterError(); }
        this.notice.set(this.pending() ? 'Outcome not confirmed. Look up the original receipt rather than sending again.' : result.message);
        return;
      }
      const id = p.action === 'CREATE' ? this.readCreateAck(result.value,p) : guid(result.value,'event ID');
      await this.verifyCommit(review,id);
    } catch {
      if (this.scope() === review.scope) this.notice.set('Outcome not confirmed. Look up the original receipt rather than sending again.');
    } finally { if (this.scope() === review.scope) this.busy.set(false); }
  }
  private refreshAfterError(): void { this.selection.set(null); this.page.reload(); }
  private readCreateAck(value: unknown, p: Preview): string {
    const x = createAck(value,'create acknowledgement'), f = p.resultFacts.origin;
    if (x.area !== f.area || x.assertion !== f.assertion || x.significanceDecision !== f.significance || x.severity !== (f.significance === 'SIGNIFICANT' ? 'Significant' : 'Normal')) throw new Error('Risk differs from reviewed facts');
    return x.riskId;
  }
  async recover(): Promise<void> {
    const r = this.pending();
    if (!r || this.scope() !== r.scope || this.busy()) return;
    this.busy.set(true);
    try { await this.verifyCommit(r); }
    catch { if (this.scope() === r.scope) this.notice.set('Receipt or current state unavailable. The original command was not sent again.'); }
    finally { if (this.scope() === r.scope) this.busy.set(false); }
  }
  private async verifyCommit(r: Review, ackId?: string): Promise<void> {
    const p = r.preview;
    const response = await this.api.get(this.base() + '/receipts/' + p.requestId + '?requestHash=' + p.requestHash,decodeQualitativeLookup);
    if (this.scope() !== r.scope) return;
    const x = response?.receipt;
    if (!response?.found || !x || x.actorUserId !== r.actorId || x.engagementId !== p.engagementId || x.requestId !== p.requestId ||
        x.requestHash !== p.requestHash || x.action !== p.action || x.revision !== p.resultFacts.revision ||
        (p.riskId && p.riskId !== x.riskId) || (ackId && ackId !== (p.action === 'CREATE' ? x.riskId : x.eventId)))
      throw new Error('Exact receipt unavailable');
    const current = await this.api.get(this.base(),decodeQualitativeRisks);
    if (this.scope() !== r.scope) return;
    const row = current?.engagementId === p.engagementId ? current?.items.find(i => i.riskId === x.riskId) : undefined;
    if (!row || BigInt(row.revision) < BigInt(x.revision) || !this.retained(row,x,p)) throw new Error('Current result differs');
    this.pending.set(null); this.selection.set(null); this.fields = this.emptyFields(); this.page.reload();
    this.notice.set(this.label[p.action] + ': recorded and verified.');
  }
  private retained(row: RiskItem, x: RiskReceipt, p: Preview): boolean {
    if (!matches(row.origin,p.resultFacts.origin)) return false;
    if (x.action === 'CREATE') return row.riskId === x.riskId;
    const key = x.action === 'BAND' ? 'assessment' : x.action === 'OWNER' ? 'owner' : 'clearance';
    const before = p.resultFacts[key], current = row[key];
    return !!before && !!current && current.id === x.eventId && matches(current,{...before,id:x.eventId});
  }
}
