import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readAmendedTerms } from '../packages/server/src/modules/commercial/letter-amendment-terms.js';
import { renderDeliverableDocx, type DeliverableSection } from '../packages/server/src/platform/deliverable-docx.js';

const section = (heading: string, ...paragraphs: string[]) => ({ heading, paragraphs });
const marker = section('Amendment to agreed terms', 'Synthetic amendment', 'Scope of work');
const scope = section('Scope of work', 'A & B <new>\nDeliverables');
const outputs = section('Deliverables', 'Audit report');
const end = section('Firm contact', 'Synthetic firm');
function read(...sections: DeliverableSection[]) {
  return readAmendedTerms(renderDeliverableDocx({ firmName: 'Test', title: 'Terms', reference: '1',
    date: new Date('2026-01-01'), addressedTo: 'Fixture', sections }));
}

test('amendment read-back distinguishes user text from section headings and retains absent fields', () => {
  assert.deepEqual(read(marker, scope, outputs, section('Exclusions', 'Firm contact'), end), {
    scope: 'A & B <new>\nDeliverables', deliverables: 'Audit report', timeline: null, exclusions: 'Firm contact', dependencies: null,
  });
});

test('unsupported or ambiguous amendment layouts cannot supply the next mandate', () => {
  assert.equal(readAmendedTerms(new Uint8Array()), null);
  for (const sections of [[scope, outputs, end], [marker, outputs, end], [marker, scope, scope, outputs, end],
    [marker, scope, outputs], [marker, scope, outputs, section('Unknown', 'Do not discard'), end],
    [marker, scope, section('Deliverables', ' '), end], [marker, scope, section('Deliverables', 'First', 'Second'), end],
    [marker, scope, outputs, section('Exclusions', 'One'), section('Timeline', 'Two'), end]])
    assert.equal(read(...sections), null);
});
