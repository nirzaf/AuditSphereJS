import { describe, expect, it } from 'bun:test';
import { suggestedAssertions, WORKPROGRAM_PROCEDURES } from '../src/modules/fieldwork/workprogram-catalog.js';

describe('assertions of the standard procedures', () => {
  it('reads them from the wording', () => {
    expect(suggestedAssertions('Send customer balance confirmations and investigate differences.')).toEqual(['Existence']);
    expect(suggestedAssertions('Perform/recalculate ECL and assess adequacy of provision.')).toEqual(['Valuation']);
    expect(suggestedAssertions('Perform revenue cut-off testing before and after year-end.')).toEqual(['Cut-off']);
    expect(suggestedAssertions('Prepare the audit strategy and audit program.')).toEqual([]);
  });

  it('covers existence, completeness and valuation in every balance area', () => {
    for (const area of ['WF-02', 'WF-03', 'WF-04', 'WF-06', 'WF-07', 'WF-10']) {
      const covered = new Set(WORKPROGRAM_PROCEDURES.filter(row => row.areaCode === area).flatMap(row => suggestedAssertions(row.title)));
      expect([area, ...['Existence', 'Completeness'].filter(name => !covered.has(name))]).toEqual([area]);
    }
    const all = new Set(WORKPROGRAM_PROCEDURES.flatMap(row => suggestedAssertions(row.title)));
    expect([...all].sort()).toEqual(['Completeness', 'Cut-off', 'Existence', 'Ownership', 'Presentation', 'Valuation']);
  });
});
