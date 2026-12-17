import { describe, expect, it } from 'vitest';
import { decodeNativeFindingCreation } from './plan-contracts';
describe('Native finding creation acknowledgement', () => {
  const expected = { findingId: '11111111-1111-4111-8111-111111111111', findingType: 'Synthetic',
    status: 'OPEN', corrected: false };
  it('accepts only a real opening identity, not a corrected or evaluated finding', () => {
    expect(decodeNativeFindingCreation(expected, 'create')).toEqual(expected);
    expect(() => decodeNativeFindingCreation({ ...expected, corrected: true }, 'create')).toThrow();
    expect(() => decodeNativeFindingCreation({ ...expected, status: 'EVALUATED' }, 'create')).toThrow();
    expect(() => decodeNativeFindingCreation({ ...expected, findingId: 'bad' }, 'create')).toThrow();
  });
});
