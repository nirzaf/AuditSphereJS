import { expect, test } from 'bun:test';
import { intakeSample } from '../scripts/parity/intake-envelope.js';

test('[AC-48] intake measurements count accepted rows and surface period and file refusals', () => {
  for (const profile of ['workbook', 'period', 'ledger'] as const) {
    expect(intakeSample(profile, 10)).toMatchObject({ profile, rows: 10, acceptedRows: 10, refusal: null, met: true });
  }
  expect(() => intakeSample('ledger', 3)).toThrow(RangeError);
  const period = intakeSample('period', 20_002);
  expect(period).toMatchObject({ acceptedRows: 0, met: false });
  expect(period.refusal).toContain('20,000-row');
  const ledger = intakeSample('ledger', 5_002);
  expect(ledger).toMatchObject({ acceptedRows: 0, met: false });
  expect(ledger.refusal).toContain('5,000 data rows');
});
