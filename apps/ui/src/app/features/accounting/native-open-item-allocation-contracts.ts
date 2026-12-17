import { guidPattern } from '../../core/contracts';

export type SourceKind = 'SALES_CREDIT' | 'PURCHASE_CREDIT';
export type InvoiceKind = 'SALES_INVOICE' | 'PURCHASE_INVOICE';
export type Disposition = 'ALLOCATE' | 'UNALLOCATE';
export type Decision = 'APPROVE' | 'RETURN';
export interface AllocationSetup { canPrepare: boolean; canReview: boolean; periodId: string; start: string; end: string; currency: string }
export interface AllocationLine { lineNumber: 1; targetKind: InvoiceKind; targetOpenItemId: string; amount: string; reversesAllocationLineId: string | null }
export interface Intent { commandId: string; sourceKind: SourceKind; sourceItemId: string; disposition: Disposition; reference: string; reason: string; lines: [AllocationLine] }
export interface OpenPrincipal { id: string; documentId: string; party: string; name: string; currency: string; amount: string;
  applied: string; open: string; kind: SourceKind | InvoiceKind; originalOpenItemId: string | null }
export interface AllocationPreview { submissionId: string; digest: string; sourceKind: SourceKind; sourceItemId: string; counterpartyId: string;
  amount: string; targetAvailable: string; sourceAvailable: string; disposition: Disposition; line: AllocationLine;
  canApprove: boolean; canReturn: boolean; postingBlock: string | null }
export interface AllocationRef { actor: string; client: string; period: string; kind: 'SUBMIT' | 'REVIEW'; command: string;
  digest: string; submission: string; source: string; target: string; disposition: Disposition; decision: Decision | null; fingerprint: string }
export const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid native allocation response');
  return v as Record<string, unknown>;
};
const empty = '00000000-0000-0000-0000-000000000000';
export const guid = (v: unknown): v is string => typeof v === 'string' && guidPattern.test(v) && v !== empty;
export const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const text = (v: unknown, max = 2000): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
export const day = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !v.startsWith('0000') &&
  Number.isFinite(Date.parse(v)) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
export function units(v: unknown): bigint {
  if (typeof v !== 'string' || !/^(?:0|[1-9]\d{0,12})\.\d{6}$/.test(v)) throw new Error('Invalid fixed-six native allocation amount');
  return BigInt(v.replace('.', ''));
}
export const nativeSource = (v: unknown): v is SourceKind => v === 'SALES_CREDIT' || v === 'PURCHASE_CREDIT';
export const invoiceKind = (v: unknown): v is InvoiceKind => v === 'SALES_INVOICE' || v === 'PURCHASE_INVOICE';
const matchesSide = (source: SourceKind, target: InvoiceKind) => source === 'SALES_CREDIT' ? target === 'SALES_INVOICE' : target === 'PURCHASE_INVOICE';
export function linkedAllocationSetup(v: unknown, currency: unknown): AllocationSetup {
  const { canPrepare, canReview, periodId, start, end, currency: actual } = object(v);
  if (typeof canPrepare !== 'boolean' || typeof canReview !== 'boolean' || !guid(periodId) ||
      !day(start) || !day(end) || start > end || typeof actual !== 'string' || !/^[A-Z]{3}$/.test(actual) || actual !== currency)
    throw new Error('Invalid linked allocation authority');
  return { canPrepare, canReview, periodId, start, end, currency: actual };
}
export function nativePrincipals(v: unknown, scope: AllocationSetup, cutoff: string): OpenPrincipal[] {
  if (!Array.isArray(v) || v.length > 1000) throw new Error('Unsupported allocation basis');
  const ids = new Set<string>();
  const applies = v.some(row => object(row)['nativeLinkedAllocationOnly'] === true);
  const rows = v.map(raw => {
    const r = object(raw);
    const { kind, openItemId: id, sourceDocumentId: documentId, counterpartyId: party, counterpartyName: name, currency,
      originalAmount: amount, appliedAmount: applied, openAmount: open, dueDate, status, asOfDate } = r;
    const linked = r['originalOpenItemId'];
    if ((!nativeSource(kind) && !invoiceKind(kind)) || !guid(id) || ids.has(id) || !guid(documentId) || !guid(party) || !text(name) ||
        typeof currency !== 'string' || currency !== scope.currency || asOfDate !== cutoff ||
        (nativeSource(kind) ? dueDate !== null || !guid(linked) || linked === id :
          !day(dueDate) || (linked !== undefined && linked !== null)) ||
        typeof amount !== 'string' || typeof applied !== 'string' || typeof open !== 'string' ||
        (applies ? r['nativeLinkedAllocationOnly'] !== true || r['allocationBasis'] !== 'CURRENT_APPROVED_NATIVE_LINKED_ALLOCATIONS_ON_VISIBLE_PRINCIPALS' :
          units(applied) !== 0n || r['allocationBasis'] !== undefined) || units(amount) <= 0n || units(amount) - units(applied) !== units(open) ||
        status !== (units(open) === 0n ? 'CREDITED' : day(dueDate) && dueDate < cutoff ? 'OVERDUE' : units(applied) ? 'PARTIAL' : 'OUTSTANDING'))
      throw new Error('Unsupported retained native principal');
    ids.add(id);
    return { id, documentId, party, name, currency, amount, applied, open, kind, originalOpenItemId: typeof linked === 'string' ? linked : null };
  });
  const combined = rows.some(row => nativeSource(row.kind));
  if (v.some(raw => combined ? object(raw)['nativeInvoiceAndCreditOnly'] !== true || object(raw)['nativeInvoiceOnly'] !== false :
      object(raw)['nativeInvoiceOnly'] !== true)) throw new Error('Mixed native principal basis');
  if (rows.some(source => nativeSource(source.kind) &&
      !rows.some(target => target.id === source.originalOpenItemId && invoiceKind(target.kind) && matchesSide(source.kind as SourceKind, target.kind) &&
        target.party === source.party && target.currency === source.currency))) throw new Error('A linked credit original is unavailable');
  return rows;
}
function oneLine(raw: unknown, sourceKind: SourceKind, disposition: Disposition): AllocationLine {
  if (!Array.isArray(raw) || raw.length !== 1) throw new Error('One linked original is required');
  const { lineNumber, targetKind, targetOpenItemId, amount, reversesAllocationLineId } = object(raw[0]);
  if (lineNumber !== 1 || !invoiceKind(targetKind) || !matchesSide(sourceKind, targetKind) || !guid(targetOpenItemId) ||
      typeof amount !== 'string' || units(amount) <= 0n || (disposition === 'ALLOCATE' ? reversesAllocationLineId !== null : !guid(reversesAllocationLineId)))
    throw new Error('Invalid principal allocation or reversal line');
  return { lineNumber: 1, targetKind, targetOpenItemId, amount, reversesAllocationLineId: typeof reversesAllocationLineId === 'string' ? reversesAllocationLineId : null };
}
export function allocationPreview(raw: unknown, client: string, scope: AllocationSetup, actor: string, review: string | null, expected?: Intent): AllocationPreview {
  const r = object(raw);
  const { submissionId, digest, sourceKind, sourceItemId, counterpartyId, currency, disposition, sourceOriginalAmount,
    sourceAvailableAmount, targetAvailableAmounts } = r;
  if (r['nativeLinkedAllocationOnly'] !== true || r['clientId'] !== client || r['periodId'] !== scope.periodId ||
      (review === null ? submissionId !== empty : !guid(submissionId)) || !hash(digest) || !nativeSource(sourceKind) || !guid(sourceItemId) || !guid(counterpartyId) ||
      currency !== scope.currency || (disposition !== 'ALLOCATE' && disposition !== 'UNALLOCATE') ||
      typeof sourceOriginalAmount !== 'string' || typeof sourceAvailableAmount !== 'string' ||
      units(sourceAvailableAmount) > units(sourceOriginalAmount) || !Array.isArray(targetAvailableAmounts) ||
      targetAvailableAmounts.length !== 1 || typeof targetAvailableAmounts[0] !== 'string') throw new Error('Invalid native allocation preview');
  units(targetAvailableAmounts[0]);
  const line = oneLine(r['lines'], sourceKind, disposition);
  if (line.targetOpenItemId === sourceItemId ||
      (review !== null ? submissionId !== review || !guid(r['makerId']) || r['makerId'] === actor || typeof r['canApprove'] !== 'boolean' ||
        typeof r['canReturn'] !== 'boolean' || (r['canApprove'] ? r['postingBlock'] !== null : !text(r['postingBlock'])) :
        !expected || expected.sourceItemId !== sourceItemId || expected.sourceKind !== sourceKind || expected.disposition !== disposition ||
        !sameLine(line, expected.lines[0]))) throw new Error('Native preview does not match the exact command');
  return { submissionId: String(submissionId), digest, sourceKind, sourceItemId, counterpartyId, amount: line.amount,
    targetAvailable: targetAvailableAmounts[0], sourceAvailable: sourceAvailableAmount, disposition, line,
    canApprove: review !== null && r['canApprove'] === true, canReturn: review !== null && r['canReturn'] === true,
    postingBlock: typeof r['postingBlock'] === 'string' ? r['postingBlock'] : null };
}
export function sameLine(a: AllocationLine, b: AllocationLine): boolean {
  return a.lineNumber === b.lineNumber && a.targetKind === b.targetKind && a.targetOpenItemId === b.targetOpenItemId &&
    a.amount === b.amount && a.reversesAllocationLineId === b.reversesAllocationLineId;
}
export const outcome = (ref: AllocationRef) => ref.kind === 'SUBMIT' ? 'SUBMITTED' : ref.decision === 'APPROVE' ? 'APPROVED' : 'RETURNED';
export async function allocationFingerprint(payload: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), n => n.toString(16).padStart(2, '0')).join('');
}
export async function matchAllocationReceipt(raw: unknown, ref: AllocationRef, lookup: boolean): Promise<string> {
  const root = object(raw);
  if (lookup && root['found'] !== true) throw new Error('No verified retained receipt');
  const r = lookup ? object(root['receipt']) : root;
  const submission = r['submissionId'];
  if (r['commandId'] !== ref.command || !guid(submission) || (ref.kind === 'REVIEW' && submission !== ref.submission) ||
      r['outcome'] !== outcome(ref) || (ref.kind === 'SUBMIT' ? r['decisionId'] !== null : !guid(r['decisionId'])))
    throw new Error('Receipt is not the current command');
  if (lookup) {
    const side = r['sourceKind'];
    if (r['clientId'] !== ref.client || r['actorUserId'] !== ref.actor || r['kind'] !== ref.kind ||
        r['disposition'] !== ref.disposition || r['sourceItemId'] !== ref.source || !nativeSource(side) ||
        oneLine(r['lines'], side, ref.disposition).targetOpenItemId !== ref.target || r['previewDigest'] !== ref.digest ||
        !hash(r['intentHash']) || r['decision'] !== ref.decision) throw new Error('Retained receipt does not match the exact actor command');
    const line = oneLine(r['lines'], side, ref.disposition);
    const check = await allocationFingerprint(ref.kind === 'SUBMIT' ? [r['reference'], r['reason'], line] : [r['decisionReason']]);
    if (check !== ref.fingerprint) throw new Error('Retained receipt has another normalized intent');
  }
  return submission;
}
export function linkedHistory(raw: unknown, client: string, page: number) {
  const r = object(raw);
  if (r['nativeLinkedAllocationOnly'] !== true || r['clientId'] !== client || r['page'] !== page || r['pageSize'] !== 25 ||
      typeof r['total'] !== 'number' || !Number.isSafeInteger(r['total']) || r['total'] < 0 || !Array.isArray(r['lines']) ||
      r['lines'].length > 25 || r['total'] < r['lines'].length || typeof r['bookkeepingActive'] !== 'boolean') throw new Error('Invalid approved allocation history');
  const ids = new Set<string>();
  const rows = r['lines'].map(raw => {
    const { allocationLineId, submissionId, sourceKind, sourceItemId, targetKind, targetOpenItemId, counterpartyId,
      currency, originalAmount, reversedAmount, reversibleAmount, reference, reason, manifestHash, createdByUserId, approvedByUserId } = object(raw);
    if (!guid(allocationLineId) || ids.has(allocationLineId) || !guid(submissionId) || !nativeSource(sourceKind) ||
        !guid(sourceItemId) || !invoiceKind(targetKind) || !matchesSide(sourceKind, targetKind) || !guid(targetOpenItemId) ||
        !guid(counterpartyId) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || typeof reversibleAmount !== 'string' ||
        units(originalAmount) <= 0n || units(originalAmount) - units(reversedAmount) !== units(reversibleAmount) ||
        !text(reference, 200) || !text(reason) || !hash(manifestHash) || !guid(createdByUserId) || !guid(approvedByUserId) || createdByUserId === approvedByUserId)
      throw new Error('Invalid retained reversible allocation line');
    ids.add(allocationLineId);
    return { allocationLineId, submissionId, sourceKind, sourceItemId, targetKind, targetOpenItemId, counterpartyId, currency,
      reversibleAmount, reference, reason };
  });
  return { rows, total: r['total'], active: r['bookkeepingActive'] };
}
