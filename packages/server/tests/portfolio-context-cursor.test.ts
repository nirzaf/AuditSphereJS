import { describe, expect, test } from 'bun:test';
import { readCursor, signCursor } from '../src/modules/practice/portfolio-ui.js';

const cursor = { c: '7e0a5aae-ca44-4841-b5e4-394519692e2c', s: 2, a: 'd1a6c2af-7210-4baf-877e-06122677ef6f', t: 'a'.repeat(64), e: 1_800_000_000_000 };

describe('context choice continuation', () => {
  test('round-trips whether or not the MAC contains the separator character', () => {
    const macs = { withUnderscore: 0, without: 0 };
    for (let i = 0; i < 200; i++) {
      const secret = `session-secret-${i}`;
      const token = signCursor(secret, cursor);
      expect(token).toMatch(/^pc1\.[A-Za-z0-9_-]+$/);
      macs[token.slice(-43).includes('_') ? 'withUnderscore' : 'without']++;
      expect(readCursor(secret, token)).toEqual(cursor);
    }
    // Both shapes must actually be exercised for this test to mean anything.
    expect(macs.withUnderscore).toBeGreaterThan(0);
    expect(macs.without).toBeGreaterThan(0);
  });

  test('rejects a continuation signed for another session or altered in transit', () => {
    const token = signCursor('session-a', cursor);
    expect(readCursor('session-b', token)).toBeNull();
    expect(readCursor('session-a', token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull();
    expect(readCursor('session-a', token.replace('pc1.', 'pc1.x'))).toBeNull();
    expect(readCursor('session-a', 'pc1.')).toBeNull();
  });
});
