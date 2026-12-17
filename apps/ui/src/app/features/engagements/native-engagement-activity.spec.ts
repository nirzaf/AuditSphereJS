import { describe, expect, it } from 'vitest';
import { decodeEngagementActivity } from './engagement-activity';
const id = '10000000-0000-4000-8000-000000000001';
const from = '2026-01-01', to = '2026-01-02', snapshotAtUtc = '2026-01-02T23:00:00Z';
const task = { id, source: 3, kind: 'Assigned', label: 'Synthetic task activity', actorUserId: null,
  atUtc: '2026-01-02T01:00:00Z', currentStatus: null, sourceHref: '/app/work' };
const page = { engagementId: id, from, to, snapshotAtUtc, nativeActivityOnly: true, supportedSources: [3, 6, 7],
  items: [task], hasMore: true, nextCursor: { id, source: 3, atUtc: task.atUtc } };
describe('Limited native engagement activity', () => {
  it('preserves only the three allowed sources and exact cursor snapshot', () => {
    expect(decodeEngagementActivity(page, id, from, to, '', snapshotAtUtc).items).toEqual([task]);
    expect(() => decodeEngagementActivity(page, id, from, to, '', '2026-01-02T22:00:00Z')).toThrow();
    expect(() => decodeEngagementActivity({ ...page, items: [task, task] }, id)).toThrow();
    expect(() => decodeEngagementActivity({ ...page, supportedSources: [3, 6] }, id)).toThrow();
    expect(() => decodeEngagementActivity({ ...page, items: [{ ...task, source: 1 }] }, id)).toThrow();
    expect(() => decodeEngagementActivity({ ...page, items: [{ ...task, sourceHref: '/untrusted' }] }, id)).toThrow();
  });
});
