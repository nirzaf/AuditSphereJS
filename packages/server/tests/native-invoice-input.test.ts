import { expect, test } from 'bun:test';
import { calculateNativeInvoiceDraft, decodeNativeInvoiceDraft, nativeInvoiceIntentHash } from '../src/modules/fieldwork/native-invoice-input.js';

const id = '446d10b2-9a61-47d6-8977-f9a98842093e';
const common = { commandId:id, invoiceId:null, periodId:id, documentDate:'2026-01-01', accountingDate:'2026-01-01',
  supplyDate:'2026-01-01', dueDate:'2026-01-03', currency:'QAR', reviewed:true,
  policy:{ currency:'QAR', decimalPlaces:2, midpointRule:'TO_EVEN', residualTreatment:'REJECT', maximumResidualMinorUnits:0, roundingAccountCode:'' } };
const line = { accountCode:'410', description:'Synthetic charge', quantity:'1', unitPrice:'1.005', discount:'0' };
const sale = { ...common, expectedRevision:'0', draftReference:'T-01', sourceReference:'', customerId:id,
  evidenceReference:'', lines:[line,{...line,unitPrice:'1.015'}] };
const buy = { ...common, expectedRevision:0, voucherReference:'P-01', supplierInvoiceReference:'S-01', supplierId:id,
  receiptDate:'2026-01-02', evidenceReference:'Synthetic', sourceReceiptId:null, statedNet:'1.02', statedTax:'0', statedGross:'1.02',
  lines:[{...line,accountCode:'510',unitPrice:'1.015',taxTreatment:'NONE',taxes:[]}] };

test('native invoice rounds each untaxed line at the exact midpoint, before summation', () => {
  const result = calculateNativeInvoiceDraft(decodeNativeInvoiceDraft('SALES',sale));
  expect(result.lines.map(l=>l.net)).toEqual(['1.000000','1.020000']);
  expect(result.net).toBe('2.020000');
  expect(calculateNativeInvoiceDraft(decodeNativeInvoiceDraft('PURCHASE',buy)).gross).toBe('1.020000');
  expect(()=>calculateNativeInvoiceDraft(decodeNativeInvoiceDraft('PURCHASE',{...buy,statedNet:'1.01'}))).toThrow();
});

test('native invoice refuses lossy purchase numbers, excess precision and raw product overflow', () => {
  expect(()=>decodeNativeInvoiceDraft('PURCHASE',{...buy,statedNet:1.02})).toThrow();
  expect(()=>decodeNativeInvoiceDraft('PURCHASE',{...buy,receiptDate:'2026-02-29'})).toThrow();
  expect(()=>decodeNativeInvoiceDraft('SALES',{...sale,lines:[{...line,unitPrice:'0.0000001'}]})).toThrow();
  expect(()=>calculateNativeInvoiceDraft(decodeNativeInvoiceDraft('SALES',{...sale,
    lines:[{...line,quantity:'1000000000',unitPrice:'9999.999999',discount:'0'},{...line,unitPrice:'10000'}]}))).toThrow();
  expect(()=>calculateNativeInvoiceDraft(decodeNativeInvoiceDraft('SALES',{...sale,lines:[{...line,quantity:'1000000000',unitPrice:'10000'}]}))).toThrow();
});

test('native replay hash normalizes accepted decimals, preserving command and actor scope', () => {
  const scope={firmId:id,clientId:id,actorId:id};
  const baseline=decodeNativeInvoiceDraft('PURCHASE',buy);
  expect(nativeInvoiceIntentHash(baseline,scope)).toEqual(nativeInvoiceIntentHash(
    decodeNativeInvoiceDraft('PURCHASE',{...buy,statedNet:'1.020000'}),scope));
  expect(nativeInvoiceIntentHash(baseline,scope)).not.toEqual(nativeInvoiceIntentHash(baseline,{...scope,actorId:'other'}));
});

test('editing requires both invoice identity and exact positive predecessor revision', () => {
  const actor = { firmId: id, clientId: id, actorId: id };
  const edit = (expectedRevision: string) => decodeNativeInvoiceDraft('SALES', { ...sale, invoiceId: id, expectedRevision });
  expect(nativeInvoiceIntentHash(edit('1'), actor)).not.toBe(nativeInvoiceIntentHash(edit('2'), actor));
  expect(edit('9007199254740993').expectedRevision).toBe('9007199254740993');
  for (const rev of ['0','01','-1','1.0','9223372036854775807']) expect(() => edit(rev)).toThrow();
  expect(() => decodeNativeInvoiceDraft('PURCHASE', { ...buy, expectedRevision: 1 })).toThrow();
  for (const expectedRevision of [0, -1, 1.2, '1', Number.MAX_SAFE_INTEGER])
    expect(() => decodeNativeInvoiceDraft('PURCHASE', { ...buy, invoiceId: id, expectedRevision })).toThrow();
  expect(decodeNativeInvoiceDraft('PURCHASE', { ...buy, invoiceId: id, expectedRevision: 1 }).invoiceId).toBe(id);
});
