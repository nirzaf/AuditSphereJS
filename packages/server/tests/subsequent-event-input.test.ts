import { describe, expect, it } from 'bun:test';
import { checked, decodeEventCommand, listQuery, stateQuery } from '../src/modules/fieldwork/subsequent-event-input.js';

const requestId = '12da9eb3-d7bd-4cba-a78c-e14fbfab2350';
const eventId = '754733b7-d46e-44d1-83fd-c26c408b9559';
const fields = { procedureId: null, periodEndDate: '2023-12-31', eventDate: '2024-02-29',
  description: ' Period after close ', classification: ' non_adjusting ', adjustmentRequired: false,
  disclosureRequired: true, disclosureReference: ' Note 30 ', rationale: ' Arises later. ', currency: ' qar ',
  financialEffect: '-9999999999999.999999', evidenceReferences: [' Memo A ', '  ', ' Memo B '] };
const create = { requestId, expectedRevision: '0', reviewBasis: '0'.repeat(64), fields, selectedRecordId: null };
const parse = (overrides: object) => decodeEventCommand({ ...create, fields: { ...fields, ...overrides } }, null, false);

describe('manual subsequent-event command boundary', () => {
  it('keeps exact decimal scale and ordered manual references', () => {
    expect(parse({}).fields).toEqual({ ...fields, currency: 'QAR', description: 'Period after close', classification: 'NON_ADJUSTING',
      disclosureReference: 'Note 30', rationale: 'Arises later.', evidenceReferences: ['Memo A', 'Memo B'] });
    expect(parse({ financialEffect: '+0.12' }).fields?.financialEffect).toBe('0.120000');
    expect(parse({ financialEffect: null }).fields?.financialEffect).toBeNull();
    expect(parse({ financialEffect: '-0' }).fields?.financialEffect).toBe('0.000000');
    for (const financialEffect of [1, ' 1 ', '1e6', '1.', '0.0000001', '10000000000000', '-10000000000000.0']) {
      expect(() => parse({ financialEffect })).toThrow();
    }
  });
  it('does not infer a decision, procedure link, or evidence currentness', () => {
    for (const bad of [{ eventDate: '2023-02-29' }, { eventDate: '2023-12-01' }, { eventDate: '0000-12-31' },
      { adjustmentRequired: true }, { adjustmentRequired: null }, { disclosureRequired: null }, { disclosureReference: ' ' },
      { classification: 'ADJUSTING' }, { rationale: ' ' }, { procedureId: eventId }, { confirmed: true },
      { currency: '0AR' }, { description: 'x\u0000' }, { description: '\ud800' }, { description: '𐐀'.repeat(2001) },
      { evidenceReferences: ['<'.repeat(3400)] }, { evidenceReferences: null }]) {
      expect(() => parse(bad)).toThrow();
    }
    expect(parse({ classification: 'PENDING_ASSESSMENT', rationale: null, evidenceReferences: [] })
      .fields?.evidenceReferences).toEqual([]);
    expect(parse({ classification: 'ADJUSTING', adjustmentRequired: true }).fields?.adjustmentRequired).toBe(true);
  });
  it('binds the exact review target, revision, preview hash and explicit assent', () => {
    const review = { ...create, selectedRecordId: eventId, fields: null,
      expectedRevision: '9007199254740993', reviewed: true, expectedRequestHash: 'b'.repeat(64) };
    expect(decodeEventCommand(review, eventId, true)).toEqual(review);
    for (const bad of [{ reviewed: false }, { reviewed: 1 }, { fields }, { selectedRecordId: null },
      { expectedRevision: '9223372036854775808' }, { expectedRevision: 1 }, { expectedRequestHash: undefined },
      { expectedRequestHash: 'not-a-hash' }, { actorId: requestId }]) {
      expect(() => decodeEventCommand({ ...review, ...bad }, eventId, true)).toThrow();
    }
    expect(() => decodeEventCommand(review, eventId, false)).toThrow();
    expect(() => decodeEventCommand(review, requestId, true)).toThrow();
    expect(checked(listQuery, { skip: '100000' })).toEqual({ skip: 100000 });
    expect(() => checked(listQuery, { skip: '100001' })).toThrow();
    expect(() => checked(stateQuery, { selectedRecordId: [eventId] })).toThrow();
  });
});
