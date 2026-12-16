import { createHash } from 'node:crypto';
import { z } from 'zod';
import { UiError } from '../../platform/ui-errors.js';

const S = 1_000_000n;
const MAX = 9_999_999_999_999_999_999n;
const fixed = (value: bigint) => (value / S).toString() + '.' + (value % S).toString().padStart(6, '0');
const scaled = (value: string) => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole!) * S + BigInt(fraction.padEnd(6, '0'));
};
const amount = z.string().regex(/^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/).transform(v => fixed(scaled(v)));
const guid = z.guid().refine(x => !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(x)).transform(x => x.toLowerCase());
const date = z.iso.date().refine(x => !x.startsWith('0000'));
const required = (max: number) => z.string().trim().min(1).max(max).refine(x => !x.includes('\0'));
const optionalText = (max: number) => z.string().trim().max(max).refine(x => !x.includes('\0'));
const exact = (max: number) => z.string().min(1).max(max).refine(x => x === x.trim() && !x.includes('\0'));
const currency = z.string().regex(/^[A-Z]{3}$/);
const policy = z.strictObject({ currency, decimalPlaces: z.number().int().min(0).max(6), midpointRule: z.literal('TO_EVEN'),
  residualTreatment: z.literal('REJECT'), maximumResidualMinorUnits: z.literal(0), roundingAccountCode: z.literal('') });
const line = z.strictObject({ accountCode: exact(100), description: exact(2000), quantity: amount, unitPrice: amount, discount: amount });
const common = { commandId: guid, invoiceId: guid.nullable(), periodId: guid, documentDate: date, accountingDate: date, supplyDate: date, dueDate: date,
  currency, policy, reviewed: z.literal(true) };
const sales = z.strictObject({ ...common, expectedRevision: z.string().regex(/^(?:0|[1-9]\d{0,18})$/).refine(r => BigInt(r) < 9223372036854775807n), draftReference: required(100), sourceReference: optionalText(200),
  customerId: guid, evidenceReference: optionalText(2000), lines: z.array(line).min(1).max(100) });
const purchase = z.strictObject({ ...common, expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1), voucherReference: required(100),
  supplierInvoiceReference: required(200), supplierId: guid, receiptDate: date, evidenceReference: required(2000), sourceReceiptId: z.null(),
  lines: z.array(line.extend({ taxTreatment: z.literal('NONE'), taxes: z.tuple([]) })).min(1).max(99),
  statedNet: amount, statedTax: amount, statedGross: amount });

type Sale = z.output<typeof sales>;
type Purchase = z.output<typeof purchase>;
export type NativeInvoiceDraftInput = ({ kind: 'SALES' } & Sale) | ({ kind: 'PURCHASE' } & Purchase);
export type InvoiceKind = NativeInvoiceDraftInput['kind'];

const invalid = () => new UiError(400, 'request.invalid');
const mapping = () => new UiError(400, 'mapping.invalid');

export function decodeNativeInvoiceDraft(kind: InvoiceKind, body: unknown): NativeInvoiceDraftInput {
  const canonical = kind === 'SALES' ? sales.safeParse(body) : purchase.safeParse(body);
  if (!canonical.success) throw invalid();
  const data = canonical.data;
  if ((data.invoiceId === null) !== (BigInt(data.expectedRevision) === 0n)) throw invalid();
  if (data.currency !== data.policy.currency || data.dueDate < data.documentDate ||
      ('receiptDate' in data && data.receiptDate < data.documentDate)) throw mapping();
  if ('supplierInvoiceReference' in data && !/[\p{L}\p{N}]/u.test(data.supplierInvoiceReference)) throw mapping();
  if (kind === 'SALES') return { kind, ...(data as Sale) };
  return { kind, ...(data as Purchase) };
}

export function calculateNativeInvoiceDraft(input: NativeInvoiceDraftInput) {
  let total = 0n;
  const minorUnits = 10n ** BigInt(6 - input.policy.decimalPlaces);
  const divisor = S * minorUnits;
  const lines = input.lines.map((line, idx) => {
    const quantity = scaled(line.quantity);
    if (quantity <= 0n || quantity > 1_000_000_000n * S) throw mapping();
    const raw = quantity * scaled(line.unitPrice) - scaled(line.discount) * S;
    if (raw < 0n || raw > MAX * S) throw mapping();
    const q = raw / divisor, rem2 = (raw % divisor) * 2n;
    const net = (q + (rem2 > divisor || (rem2 === divisor && q % 2n === 1n) ? 1n : 0n)) * minorUnits;
    if (net > MAX) throw mapping();
    total += net;
    if (total > MAX) throw mapping();
    return { lineNumber: idx + 1, ...line, net: fixed(net), tax: '0.000000' as const, gross: fixed(net) };
  });
  const net = fixed(total);
  if (input.kind === 'PURCHASE' && (input.statedNet !== net || input.statedGross !== net || input.statedTax !== '0.000000')) throw mapping();
  return { engineVersion: 'native-invoice-line-net-v1' as const, lines, net, tax: '0.000000' as const, gross: net };
}

// Exact database intent as consumed by native_operational_invoice_intent(firm,client,actor,kind,jsonb).
// The service supplies scope; the SQL result, not the diagnostic TS hash below, is persisted.
export function nativeInvoiceIntentPayload(input: NativeInvoiceDraftInput) {
  return { commandId: input.commandId, periodId: input.periodId, partyId: input.kind === 'SALES' ? input.customerId : input.supplierId,
    reference: input.kind === 'SALES' ? input.draftReference : input.voucherReference,
    sourceReference: input.kind === 'SALES' ? input.sourceReference : input.supplierInvoiceReference,
    evidenceReference: input.evidenceReference, documentDate: input.documentDate, accountingDate: input.accountingDate,
    supplyDate: input.supplyDate, dueDate: input.dueDate, receiptDate: input.kind === 'PURCHASE' ? input.receiptDate : null,
    currency: input.currency, policy: input.policy,
    lines: input.lines.map(({accountCode,description,quantity,unitPrice,discount}) => ({accountCode,description,quantity,unitPrice,discount})),
    statedNet: input.kind === 'PURCHASE' ? input.statedNet : null, statedTax: input.kind === 'PURCHASE' ? input.statedTax : null,
    statedGross: input.kind === 'PURCHASE' ? input.statedGross : null };
}

// Strict decoder fixes field order and retained wire scale. This is a native replay hash,
// not a claim of byte equivalence to System.Text.Json's private intent serialization.
export function nativeInvoiceIntentHash(input: NativeInvoiceDraftInput, scope: { firmId: string; clientId: string; actorId: string }) {
  return createHash('sha256').update(JSON.stringify({
    ...(input.invoiceId === null ? { version: 'native-operational-invoice-draft-v1' } : {
      version: 'native-operational-invoice-edit-v2', invoiceId: input.invoiceId, expectedRevision: String(input.expectedRevision),
    }), firmId: scope.firmId, clientId: scope.clientId, actorId: scope.actorId, kind: input.kind, input: nativeInvoiceIntentPayload(input),
  })).digest('hex');
}

type Account = { id: string; accountCode: string; accountName: string; accountType: string };
export function projectNativeInvoiceLines(input: NativeInvoiceDraftInput, calculation: ReturnType<typeof calculateNativeInvoiceDraft>,
  approvedAccounts: readonly Account[]) {
  const byCode = new Map(approvedAccounts.map(a => [a.accountCode,a]));
  if (byCode.size !== approvedAccounts.length) throw mapping();
  return calculation.lines.map(line => {
    const account = byCode.get(line.accountCode);
    if (!account || (input.kind === 'SALES' ? account.accountType !== 'INCOME' : !['ASSET','EXPENSE'].includes(account.accountType))) throw mapping();
    return { ...line, accountId: account.id, accountName: account.accountName };
  });
}
