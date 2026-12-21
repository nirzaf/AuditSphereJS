import assert from 'node:assert/strict';
import { OperationalMetrics } from '../src/platform/observability/metrics.js';
import { sampleUncertainOutcomes } from '../src/platform/observability/uncertain-outcomes.js';

/** A fresh registry models worker restart against an existing database. */
export async function assertUncertainOutcomes(db: Parameters<typeof sampleUncertainOutcomes>[0],
  expected: { operations: number; engagement: number; commercial: number }) {
  const metrics = new OperationalMetrics(false);
  try {
    await sampleUncertainOutcomes(db, metrics);
    const lines = metrics.render().split('\n').filter(line => line.startsWith('auditsphere_uncertain_outcomes{'));
    assert.deepEqual(lines, [
      `auditsphere_uncertain_outcomes{source="background_operation"} ${expected.operations}`,
      `auditsphere_uncertain_outcomes{source="engagement_mail"} ${expected.engagement}`,
      `auditsphere_uncertain_outcomes{source="commercial_mail"} ${expected.commercial}`,
    ]);
  } finally { metrics.close(); }
}
