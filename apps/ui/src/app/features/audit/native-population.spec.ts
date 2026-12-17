import { describe, expect, it } from 'vitest';
import { decodeNativePopulationCreation } from './plan-contracts';
import { decodePopulation } from './records';

describe('Native declared populations', () => {
  const populationId = '10000000-0000-4000-8000-000000000001';
  const engagementId = '10000000-0000-4000-8000-000000000002';
  const ack = { populationId, purpose: 'Manual sales population', rowCount: 3, monetaryControlTotal: '10.000001', status: 'PENDING_APPROVAL' };
  const detail = { id: populationId, engagementId, purpose: ack.purpose, assertion: 'Completeness', rowCount: ack.rowCount,
    sourceReceiptReference: 'Synthetic manual reference', extractionParameters: 'Stated filter only', currency: 'QAR',
    monetaryControlTotal: ack.monetaryControlTotal, status: ack.status, createdAt: '2026-01-01T10:00:00Z',
    evidence: null, exclusions: null, selections: null, nativeDeclaredOnly: true };
  it('requires exact pending receipt and six-place decimal text', () => {
    expect(decodeNativePopulationCreation(ack, 'ack')).toEqual(ack);
    expect(() => decodeNativePopulationCreation({ ...ack, status: 'APPROVED' }, 'ack')).toThrow();
    expect(() => decodeNativePopulationCreation({ ...ack, monetaryControlTotal: 10.000001 }, 'ack')).toThrow();
    expect(() => decodeNativePopulationCreation({ ...ack, rowCount: 1.5 }, 'ack')).toThrow();
  });
  it('preserves unsupported data as null and rejects assumed empty or approved detail', () => {
    expect(decodePopulation(detail, 'detail')).toEqual(detail);
    for (const changed of [{ evidence: [] }, { selections: [] }, { status: 'APPROVED' }, { nativeDeclaredOnly: false }])
      expect(() => decodePopulation({ ...detail, ...changed }, 'detail')).toThrow();
  });
});
