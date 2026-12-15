import { describe, it, expect } from 'bun:test';
import { mailAddress } from '../packages/server/src/platform/mail-address.js';

describe('correspondence mail address check', () => {
  it('returns the bare address of a plain or named address', () => {
    expect(mailAddress('pat@example.test')).toBe('pat@example.test');
    expect(mailAddress('  pat.lee@mail.example.test ')).toBe('pat.lee@mail.example.test');
    expect(mailAddress('Pat Lee <pat@example.test>')).toBe('pat@example.test');
    expect(mailAddress('"Lee, Pat" <pat@example.test>')).toBe('pat@example.test');
  });
  it('refuses anything a mail service could misread', () => {
    for (const value of ['', 'pat', '@example.test', 'pat@', 'pat@@example.test', 'pat@a@b.test', 'pat lee@example.test',
      'pat@example..test', '.pat@example.test', 'pat.@example.test', 'pat@-example.test', 'a@b.test, c@d.test',
      '<pat@example.test', 'pat@example.test>', '"pat"@example.test', 'pat@[127.0.0.1]', null, undefined])
      expect(mailAddress(value as string | null | undefined), String(value)).toBeNull();
  });
});
