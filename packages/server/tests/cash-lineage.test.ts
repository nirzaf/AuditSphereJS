import { expect, test } from 'bun:test';
import { cashLineage } from '../src/modules/reporting/cash-lineage.js';

const line = { id: 'line', journalId: 'journal', journal: 'J+1', postingDate: '2025-01-01', accountCode: '003', amount: '-10.000001' };
const ledger = { batchId: 'batch', sourceHash: 'hash', currency: 'QAR', lines: [line], events: [{ journalId: 'journal', amount: '10.000001' }] };
function movement(amount: string, signedAmount: string, isNonCash = false) {
  return { section: 'OPERATING' as const, description: 'Reconciliation', amount, isNonCash, movementDate: line.postingDate,
    activityCode: 'A', sourceReferences: ['J+1'], classificationRationale: 'Reconcile to journal',
    sourceAllocations: [{ generalLedgerLineId: line.id, signedAmount }] };
}
const schedules = (...cashFlowLines: ReturnType<typeof movement>[]) => ({ cashAccountCodes: ['001'], cashFlowLines });

test('cash allocations reconcile at six places and match the System.Text.Json source digest', () => {
  const split = schedules(movement('10', '-10'), movement('0.000001', '-0.000001'));
  const result = cashLineage(split, ledger);
  expect(result).toMatchObject({ passed: true, resolved: 2, unexplained: 0 });
  expect(result.movements[0].links[0].sourceLineHash).toBe('2961d86dc3efef30c30e3539f291d9f4336a585357edca766ae77991c08bc6af');
  expect(cashLineage(schedules(split.cashFlowLines[0]), ledger)).toMatchObject({ passed: false, resolved: 0, unexplained: 1 });
  expect(cashLineage(split, { ...ledger, events: [...ledger.events, { journalId: 'other', amount: '-0.000001' }] }))
    .toMatchObject({ passed: false, resolved: 2, unexplained: 1 });
});

test('cash links reject cumulative overdraw, wrong direction, missing lines and cash counterparts', () => {
  const first = movement('10', '-10');
  expect(() => cashLineage(schedules(first, movement('0.000002', '-0.000002')), ledger)).toThrow();
  expect(() => cashLineage(schedules(movement('-1', '1')), ledger)).toThrow();
  expect(() => cashLineage(schedules(first), { ...ledger, lines: [] })).toThrow();
  expect(() => cashLineage(schedules(first), { ...ledger, lines: [{ ...line, accountCode: '001' }] })).toThrow();
});

test('noncash allocations retain their sign and require a journal without cash legs', () => {
  const noncash = schedules(movement('-10.000001', '-10.000001', true));
  expect(cashLineage(noncash, { ...ledger, events: [] }).passed).toBe(true);
  expect(() => cashLineage(noncash, ledger)).toThrow();
  expect(() => cashLineage(schedules(movement('10', '-10')), { ...ledger, events: [] })).toThrow();
});
