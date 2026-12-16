import { expect, test } from 'bun:test';
import { counterpartyCommand, counterpartyPage } from '../src/modules/fieldwork/counterparty-input.js';

const party = { legalName: '  Ｓynthetic Labs  ', displayName: 'Field laboratory', country: 'qa',
  role: 'both', externalSystem: ' Example ', externalReference: ' １０ ', defaultCurrency: 'qar' };
const submit = (row: object) => counterpartyCommand('create', { party: { ...party, ...row }, reviewed: true });

test('normalizes names and optional source labels for scoped duplicate screening without replacing the display text', () => {
  expect(submit({})).toMatchObject({ kind: 'create', data: {
    legalName: 'Ｓynthetic Labs', normalizedLegalName: 'SYNTHETIC LABS', country: 'QA', role: 'BOTH',
    normalizedExternalSystem: 'EXAMPLE', normalizedExternalReference: '10', externalReference: '１０', defaultCurrency: 'QAR',
  } });
  expect(submit({ externalSystem: null, externalReference: null })).toMatchObject({ data: {
    normalizedExternalSystem: null, normalizedExternalReference: null,
  } });
  for (const row of [{ externalReference: '' }, { country: '999' }, { legalName: '  ' }, { displayName: 'x'.repeat(301) },
    { role: 'STAFF' }, { source: 'email' }, { taxIdentifier: 'x\0' }, { contactDetails: '\ud800' }])
    expect(() => submit(row)).toThrow();
});

test('binds amendment commands to a reviewed positive Int64 and never accepts approval or identity in contact fields', () => {
  const request = { reviewed: true, expectedRevision: '9007199254740994', reason: '  Source updated ', displayName: 'New' };
  expect(counterpartyCommand('propose', request)).toMatchObject({ expectedRevision: 9007199254740994n, data: { reason: 'Source updated' } });
  for (const extra of [{ reviewed: false }, { decision: 'APPROVE' }, { actorId: 'owner' }, { reason: '' },
    { expectedRevision: 1 }, { expectedRevision: '9223372036854775807' }, { expectedRevision: '0' }])
    expect(() => counterpartyCommand('propose', { ...request, ...extra })).toThrow();
  const decision = { expectedRevision: '2', decision: 'REJECT', reason: 'Contact not verified', reviewed: true };
  expect(counterpartyCommand('review', decision)).toMatchObject({ expectedRevision: 2n, decision: 'REJECT' });
  for (const extra of [{ reviewed: false }, { expectedRevision: '1' }, { decision: 'APPROVED' }, { paymentTerms: 'due now' }])
    expect(() => counterpartyCommand('review', { ...decision, ...extra })).toThrow();
});

test('bounds client catalogue and revision history separately', () => {
  expect(counterpartyPage({}, false)).toEqual({ page: 0, pageSize: 25, role: null });
  expect(counterpartyPage({ page: '10000', pageSize: '100', role: 'BOTH' }, false).page).toBe(10000);
  for (const input of [{ page: '10001' }, { pageSize: '0' }, { pageSize: '101' }, { role: 'STAFF' }])
    expect(() => counterpartyPage(input, false)).toThrow();
  expect(() => counterpartyPage({ role: 'SUPPLIER' }, true)).toThrow();
});
