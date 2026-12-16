import { describe, expect, it } from 'bun:test';
import { nativePbcPack, reviewNativePbcPack, type NativePbcPackPlan } from '../src/modules/practice/workflow-pbc-pack.js';

const uuid = (n: number) => `12345678-1111-4222-8333-${String(n).padStart(12, '0')}`;
const actor = { userId: uuid(1), firmId: uuid(2), generation: '24' };
const definition = { objective: 'Inspect year-end schedules', entityScope: 'FinancialStatementAudit',
  area: 'Cash', requestedFormat: 'PDF', controlTotals: null, confidentiality: 'Confidential', acceptanceCriteria: 'Complete schedules' };
const pbc = { state: 'READY_DRAFT', definition, periodStart: '2026-01-01', periodEnd: '2026-12-31', dueDate: '2027-02-10',
  clientOwnerUserId: uuid(3), firmOwnerUserId: actor.userId, reviewerUserId: uuid(4), pbcRequestId: null };
const step = { templateStepId: uuid(5), stepKey: 'bank-schedule', title: 'Request bank schedule', pbc };
const plan: NativePbcPackPlan = { engagementId: uuid(6), templateRevisionId: uuid(7), templateVersion: 2,
  previewDigest: 'a'.repeat(64), steps: [step] };
const select = (item: Record<string, unknown> = {}) =>
  nativePbcPack.parse({ queueForDelivery: false, items: [{ stepKey: step.stepKey, ...item }] });

describe('native retained single unsent PBC pack review', () => {
  it('returns the exact wire shape with no recipient or delivery and equal pinned inputs', () => {
    const result = reviewNativePbcPack(actor, plan, select());
    expect(result).toEqual({ engagementId: plan.engagementId, templateRevisionId: plan.templateRevisionId, templateVersion: 2,
      reviewDigest: expect.stringMatching(/^[0-9a-f]{64}$/), queueForDelivery: false, items: [{
        stepKey: step.stepKey, templateStepId: step.templateStepId, title: step.title, definition,
        periodStart: pbc.periodStart, periodEnd: pbc.periodEnd, dueDate: pbc.dueDate,
        clientOwnerUserId: pbc.clientOwnerUserId, firmOwnerUserId: pbc.firmOwnerUserId, reviewerUserId: pbc.reviewerUserId,
        recipientEmail: null,
      }] });
    expect(reviewNativePbcPack(actor, plan, select({ objective: ' ' + definition.objective + ' ', dueDate: pbc.dueDate }))).toEqual(result);
    expect(reviewNativePbcPack(actor, plan, select({ objective: null, dueDate: null }))).toEqual(result);
  });

  it('rejects amended values, extra identities, multiple items, invalid calendar dates, and delivery', () => {
    for (const body of [{ items: [{ stepKey: step.stepKey }], queueForDelivery: true },
      { items: [], queueForDelivery: false }, { items: [step, step], queueForDelivery: false },
      { items: [{ stepKey: step.stepKey, recipientEmail: 'attacker@example.test' }], queueForDelivery: false },
      { items: [{ stepKey: step.stepKey, dueDate: '2027-02-29' }], queueForDelivery: false }])
      expect(nativePbcPack.safeParse(body).success).toBe(false);
    expect(() => reviewNativePbcPack(actor, plan, select({ objective: 'Changed objective' }))).toThrow();
    expect(() => reviewNativePbcPack(actor, plan, select({ dueDate: '2027-02-11' }))).toThrow();
  });

  it('binds digest to active preview, actors, generation and exact source pins without accepting a historic linked record', () => {
    const { reviewDigest } = reviewNativePbcPack(actor, plan, select());
    expect(reviewNativePbcPack({ ...actor, generation: '25' }, plan, select()).reviewDigest).not.toBe(reviewDigest);
    expect(reviewNativePbcPack(actor, { ...plan, previewDigest: 'b'.repeat(64) }, select()).reviewDigest).not.toBe(reviewDigest);
    expect(reviewNativePbcPack(actor, { ...plan, steps: [{ ...step, pbc: { ...pbc, reviewerUserId: uuid(8) } }] }, select()).reviewDigest).not.toBe(reviewDigest);
    for (const changed of [{ ...pbc, state: 'OWNERS_REQUIRED' }, { ...pbc, pbcRequestId: uuid(9) },
      { ...pbc, reviewerUserId: actor.userId }, { ...pbc, periodEnd: '2025-12-31' },
      { ...pbc, definition: { ...definition, controlTotals: '' } }])
      expect(() => reviewNativePbcPack(actor, { ...plan, steps: [{ ...step, pbc: changed }] }, select())).toThrow();
  });
});
