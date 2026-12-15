import { describe, expect, it } from 'bun:test';
import { financePageRequest } from '../src/modules/commercial/portal-finance.js';

const agreementId = 'baaa0001-0000-4000-8000-000000000001';
const id = '0fbc5f2e-1fb5-456b-a640-2ffcbb649ff0';
const time = '2026-12-15T09:07:34.1234560+00:00';
const encode = (...parts: string[]) => Buffer.from(parts.join('\n')).toString('base64url');

describe('portal finance continuation keys', () => {
  it('preserves the six PostgreSQL fractional digits in the .NET timestamp', () => {
    expect(financePageRequest({ cursor: encode('v1', time, id) })).toEqual({ pageSize: 50, after: { time, id, kind: '' } });
    const cursor = encode('v1', agreementId, time, id, 'BALANCE');
    expect(financePageRequest({ pageSize: '1', cursor }, agreementId)).toEqual({ pageSize: 1, after: { time, id, kind: 'BALANCE' } });
    expect(() => financePageRequest({ cursor }, id)).toThrow();
    expect(() => financePageRequest({ cursor })).toThrow();
  });
  it('rejects duplicate, oversized, noncanonical and malformed parameters', () => {
    for (const pageSize of ['0', '51', '1.0', '+1', ' 1', ['1', '1']]) expect(() => financePageRequest({ pageSize })).toThrow();
    const valid = encode('v1', time, id);
    for (const cursor of ['', [valid, valid], valid + '=', 'A'.repeat(257), encode('v2', time, id),
      encode('v1', time.replace('4560', '4561'), id), encode('v1', time.replace('12-15', '02-30'), id),
      encode('v1', time.replace('+00:00', 'Z'), id), encode('v1', time, id.toUpperCase())])
      expect(() => financePageRequest({ cursor })).toThrow();
    for (const kind of ['OTHER', '', 'advance'])
      expect(() => financePageRequest({ cursor: encode('v1', agreementId, time, id, kind) }, agreementId)).toThrow();
  });
});
