import { expect, test } from 'bun:test';
import { independentReviewer } from '../src/modules/governance/risk-reviewer.js';

test('a significant risk needs a named reviewer independent of both assessment and execution', () => {
  const partner = { userId: 'partner', assignmentId: 'assignment', name: 'Review Partner' };
  expect(independentReviewer(partner, 'assessor', 'manager')).toEqual(partner);
  expect(independentReviewer(partner, 'partner', 'manager')).toBeNull();
  expect(independentReviewer(partner, 'assessor', 'partner')).toBeNull();
  expect(independentReviewer(partner, 'assessor')).toBeNull();
  expect(independentReviewer(null, 'assessor', 'manager')).toBeNull();
});
