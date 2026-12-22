import { describe, expect, test } from 'bun:test';
import { indexOfIgnoreCase, librarySnippet, trimInvariant, upperInvariant } from '../src/modules/practice/technical-library.js';

describe('technical library (source TechnicalLibraryService)', () => {
  test('codes trim Unicode white space and upper-case one unit at a time, as .NET does', () => {
    expect(upperInvariant(trimInvariant('  isa-315  '))).toBe('ISA-315');
    expect(upperInvariant('straße')).toBe('STRAßE');
    expect(upperInvariant('ifrs 16 ǆ')).toBe('IFRS 16 Ǆ');
  });

  test('matching ignores case over UTF-16 units without changing their positions', () => {
    expect(indexOfIgnoreCase('Lease LIABILITY measurement', 'liability')).toBe(6);
    expect(indexOfIgnoreCase('Straße', 'SS')).toBe(-1);
    expect(indexOfIgnoreCase('abc', 'abcd')).toBe(-1);
    expect(indexOfIgnoreCase('a🗂𐐀', '𐐨')).toBe(3);
  });

  test('a snippet keeps 160 units around the first match, else the start of the body', () => {
    expect(librarySnippet('Short body', 'missing')).toBe('Short body');
    const long = 'x'.repeat(200);
    expect(librarySnippet(long, 'missing')).toBe(`${'x'.repeat(157)}…`);
    const body = `${'a'.repeat(100)}TARGET${'b'.repeat(200)}`;
    const snippet = librarySnippet(body, 'target');
    expect(snippet).toBe(`…${'a'.repeat(60)}TARGET${'b'.repeat(94)}…`);
    expect(librarySnippet(`TARGET${'b'.repeat(10)}`, 'target')).toBe(`TARGET${'b'.repeat(10)}`);
    expect(librarySnippet(`${'a'.repeat(70)}TARGET`, 'target')).toBe(`…${'a'.repeat(60)}TARGET`);
    expect(librarySnippet(`${'a'.repeat(170)}𐐀${'b'.repeat(100)}`, '𐐨'))
      .toBe(`…${'a'.repeat(60)}𐐀${'b'.repeat(98)}…`);
  });
});
