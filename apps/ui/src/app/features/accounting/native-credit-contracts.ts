import { guidPattern } from '../../core/contracts';
import { nativePurchaseHistory, nativeSalesHistory } from './native-invoice-history';

export type Side = 'sales' | 'purchase';
export interface CreditSetup { canSubmitSales: boolean; canSubmitPurchase: boolean; canReturnSales: boolean; canReturnPurchase: boolean; canApprove?: boolean }
export interface CreditLine { originalLineNumber: number; accountCode: string; amount: string }
export interface Origin { invoiceId: string; submissionId: string; periodId: string; supplierId: string | null; payableRoleId: string | null;
  currency: string; lines: CreditLine[] }
export const object = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid credit record');
  return raw as Record<string, unknown>;
};
export const uuid = (v: unknown): v is string => typeof v === 'string' && guidPattern.test(v);
export const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const nonblank = (v: unknown, max = 2000): v is string => typeof v === 'string' && !!v.trim() && v.length <= max;
const currencyCode = (v: unknown): v is string => typeof v === 'string' && /^[A-Z]{3}$/.test(v);
const day = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
export function units(v: unknown): bigint {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,12})\.\d{6}$/.test(v)) throw new Error('Invalid fixed-six credit amount');
  return BigInt(v.replace('.', ''));
}
export function sourceAmount(v: unknown): string {
  if (typeof v !== 'string' || !/^(0|[1-9]\d{0,12})(\.\d{1,6})?$/.test(v)) throw new Error('Invalid original amount');
  const [whole, fraction = ''] = v.split('.');
  return whole + '.' + fraction.padEnd(6, '0');
}
export function nativeCreditSetup(value: unknown): CreditSetup {
  const r = object(value), { canSubmitSales, canSubmitPurchase, canReturnSales, canReturnPurchase } = r;
  if (typeof canSubmitSales !== 'boolean' || typeof canSubmitPurchase !== 'boolean' ||
      typeof canReturnSales !== 'boolean' || typeof canReturnPurchase !== 'boolean' ||
      (r['canApprove'] !== undefined && typeof r['canApprove'] !== 'boolean')) throw new Error('Invalid native credit capability');
  return { canSubmitSales, canSubmitPurchase, canReturnSales, canReturnPurchase, ...(typeof r['canApprove'] === 'boolean' ? { canApprove: r['canApprove'] } : {}) };
}
function sourceLine(raw: unknown): CreditLine {
  const { originalLineNumber, accountCode, amount } = object(raw);
  if (typeof originalLineNumber !== 'number' || !Number.isInteger(originalLineNumber) || originalLineNumber < 1 ||
      originalLineNumber > 100 || !nonblank(accountCode, 100)) throw new Error('Invalid original line');
  return { originalLineNumber, accountCode, amount: sourceAmount(amount) };
}
function originalLines(raw: unknown): CreditLine[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 100) throw new Error('Invalid original lines');
  const rows = raw.map(sourceLine).sort((a, b) => a.originalLineNumber - b.originalLineNumber);
  if (new Set(rows.map(row => row.originalLineNumber)).size !== rows.length) throw new Error('Duplicate original line');
  return rows;
}
export function saleOrigin(raw: unknown, client: string, invoice: string, actor: string): Origin {
  const history = nativeSalesHistory(raw, client, invoice, actor);
  if (object(raw)['nativeCreditEligible'] !== true || !history.posted || !history.bookkeepingActive || history.decision !== 'APPROVE' ||
      !uuid(history.submissionId) || !history.manifest) throw new Error('Original sales invoice is not eligible');
  return { invoiceId: invoice, submissionId: history.submissionId, periodId: history.periodId, currency: history.currency,
    lines: originalLines(history.sourceLines.map(line => ({ ...line, originalLineNumber: line.lineNumber }))),
    supplierId: null, payableRoleId: null };
}
export function purchaseOrigins(raw: unknown, client: string): Origin[] {
  const records = nativePurchaseHistory(raw, client);
  return (raw as unknown[]).flatMap((row, index) => {
    const native = object(row), candidate = native['nativeCreditOrigin'];
    if (candidate === undefined) return [];
    const { invoiceId, submissionId, periodId, supplierId, payableRoleId, currency, lines } = object(candidate);
    const source = records[index];
    if (source.state !== 'POSTED' || source.invoiceId !== invoiceId || source.submissionId !== submissionId ||
        native['supplierId'] !== supplierId || source.currency !== currency || !uuid(invoiceId) || !uuid(submissionId) ||
        !uuid(periodId) || !uuid(supplierId) || !uuid(payableRoleId) || !currencyCode(currency)) throw new Error('Original purchase is not eligible');
    return [{ invoiceId, submissionId, periodId, supplierId, payableRoleId, currency, lines: originalLines(lines) }];
  });
}
export interface CreditPreview {
  creditNoteId: string; invoiceId: string; originalSubmissionId: string; periodId: string; submissionId: string | null;
  reference: string; total: string; currency: string; digest: string; duplicateWarning: boolean; canApprove: boolean;
  rows: { originalLineNumber: number; accountCode: string; amount: string; debit: string; credit: string }[];
}
export function decodeCreditPreview(raw: unknown, side: Side, client: string, actor: string, reviewId: string | null,
  expected?: { origin: Origin; credit: string; reference: string; postingDate: string; reason: string; sourceBasis: string; lines: CreditLine[] }): CreditPreview {
  const v = object(raw), m = object(v['manifest']);
  const invoiceId = m[side === 'sales' ? 'invoiceId' : 'originalInvoiceId'];
  const { creditNoteId, originalSubmissionId, periodId, currency, totalCredit, lines } = m;
  const reference = m['creditNoteReference'], digest = v['digest'];
  const canApprove = reviewId !== null && v['nativeCreditPosting'] === true &&
    v['nativeCreditReturnOnly'] === false && v['canPost'] === true && v['postingBlock'] === null;
  if ((!canApprove && (v['nativeCreditReturnOnly'] !== true || v['nativeCreditPosting'] === true)) || v['clientId'] !== client || v['periodId'] !== periodId ||
      v['creditNoteId'] !== creditNoteId || v[side === 'sales' ? 'invoiceId' : 'originalInvoiceId'] !== invoiceId ||
      !uuid(creditNoteId) || !uuid(invoiceId) || !uuid(originalSubmissionId) || !uuid(m['originalOpenItemId']) || !uuid(periodId) ||
      !currencyCode(currency) || !hash(m['originalManifestHash']) || !hash(digest) || !nonblank(reference, 200) ||
      !day(m['postingDate']) || !nonblank(m['reason']) || !nonblank(m['sourceBasis']) ||
      m['sourceReceiptId'] !== null || m['sourceReceiptHash'] !== null ||
      m['version'] !== (side === 'sales' ? 'client-sales-credit-v1' : 'client-purchase-credit-v1') ||
      (side === 'sales' ? m['originalTaxTreatment'] !== 'NONE' : m['unlinkedExceptionRationale'] !== '' ||
        !uuid(m['supplierId']) || !uuid(m['payableRoleId'])) ||
      typeof totalCredit !== 'string' || !Array.isArray(lines) || lines.length < 2 || lines.length > 101) throw new Error('Invalid retained credit basis');
  if (reviewId !== null) {
    if (v['submissionId'] !== reviewId || !uuid(v['makerId']) || v['makerId'] === actor || v['canReturn'] !== true ||
        (!canApprove && (v['canPost'] !== false || !nonblank(v['postingBlock']))) ||
        !uuid(v['journalId']) || !nonblank(v['journalRevision'], 19))
      throw new Error('Invalid independent return basis');
  } else if (!expected || v['totalCredit'] !== totalCredit || v['currency'] !== currency || expected.credit !== creditNoteId ||
      expected.origin.invoiceId !== invoiceId || expected.origin.submissionId !== originalSubmissionId ||
      expected.origin.periodId !== periodId || expected.origin.currency !== currency || expected.reference !== reference ||
      expected.postingDate !== m['postingDate'] || expected.reason !== m['reason'] || expected.sourceBasis !== m['sourceBasis'] ||
      (side === 'purchase' && (expected.origin.supplierId !== m['supplierId'] || expected.origin.payableRoleId !== m['payableRoleId'])))
    throw new Error('Credit preview does not match selected original');
  let positive = 0n, balance = 0n;
  const seen = new Set<number>();
  const rows = lines.map((raw, index) => {
    const row = object(raw), n = row['originalLineNumber'], accountCode = row['accountCode'];
    const d = row['debit'], c = row['credit'], a = row['creditAmount'], debit = units(d), credit = units(c), amount = units(a);
    if (typeof d !== 'string' || typeof c !== 'string' || typeof a !== 'string' || typeof n !== 'number' || !Number.isInteger(n) ||
        n < 0 || n > 100 || seen.has(n) || !uuid(row['accountId']) || !nonblank(accountCode, 100) ||
        row['lineNumber'] !== index + 1 || (n === 0) !== (index === lines.length - 1) ||
        amount <= 0n || ((debit === 0n) === (credit === 0n)) || debit + credit !== amount ||
        (debit > 0n) !== (side === 'sales' ? n !== 0 : n === 0)) throw new Error('Invalid credit movement direction');
    if (expected && n > 0 && !expected.lines.some(line => line.originalLineNumber === n &&
        line.accountCode === accountCode && units(line.amount) === amount)) throw new Error('Credit lines differ from reviewed input');
    if (n > 0) positive += amount;
    balance += debit - credit;
    seen.add(n);
    return { originalLineNumber: n, accountCode, amount: a, debit: d, credit: c };
  });
  if (balance !== 0n || positive !== units(totalCredit) || expected && expected.lines.length !== rows.length - 1)
    throw new Error('Credit amounts are inconsistent');
  return { creditNoteId, invoiceId, originalSubmissionId, periodId, submissionId: reviewId, reference, total: totalCredit, currency, digest, rows, canApprove,
    duplicateWarning: v['duplicateWarning'] === true || (Array.isArray(v['duplicateWarnings']) && v['duplicateWarnings'].length > 0) };
}
export interface CreditPending { actor: string; client: string; side: Side; kind: 'SUBMIT' | 'REVIEW'; command: string; credit: string;
  invoice: string; submission: string | null; decision?: 'RETURN' | 'APPROVE' }
export function creditReceipt(raw: unknown, p: CreditPending): string {
  const r = object(raw);
  const submission = r['submissionId'];
  if (r['commandId'] !== p.command || r['creditNoteId'] !== p.credit || r['actorUserId'] !== p.actor ||
      r['kind'] !== p.kind || !hash(r['intentHash']) || !uuid(submission) || (p.side === 'sales' && r['invoiceId'] !== p.invoice) ||
      (p.kind === 'SUBMIT' ? r['outcome'] !== 'SUBMITTED' || r['decisionId'] !== null :
        r['outcome'] !== (p.decision === 'APPROVE' ? 'POSTED' : 'RETURNED') || submission !== p.submission || !uuid(r['decisionId']))) throw new Error('Credit receipt does not match');
  return submission;
}
export function creditHistory(raw: unknown, side: Side) {
  if (!Array.isArray(raw) || raw.length > 100) throw new Error('Credit history is unavailable');
  const ids = new Set<string>();
  return raw.map(row => {
    const r = object(row);
    const { creditNoteId, submissionId, creditNoteReference, state, amount, currency, decisionReason } = r;
    const posted = state === 'POSTED';
    if ((posted ? r['nativeCreditPosting'] !== true || r['nativeCreditReturnOnly'] !== false || !uuid(r['journalId']) :
        r['nativeCreditReturnOnly'] !== true || r['nativeCreditPosting'] === true || (state !== 'SUBMITTED' && state !== 'RETURNED')) ||
        !uuid(creditNoteId) || !uuid(submissionId) || ids.has(submissionId) ||
        !nonblank(creditNoteReference, 200) || !currencyCode(currency) ||
        r[side === 'sales' ? 'unappliedCustomerCredit' : 'unappliedSupplierDebit'] !== posted ||
        (state === 'SUBMITTED' ? r['decision'] !== null : r['decision'] !== (posted ? 'APPROVE' : 'RETURN') || !nonblank(decisionReason)) ||
        typeof amount !== 'string' || units(amount) <= 0n) throw new Error('Credit history has unsupported posting provenance');
    ids.add(submissionId);
    return { creditNoteId, submissionId, creditNoteReference, state, amount, currency, decisionReason: String(decisionReason ?? '') };
  });
}
