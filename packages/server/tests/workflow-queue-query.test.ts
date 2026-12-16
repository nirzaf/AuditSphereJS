import { describe, expect, it } from 'bun:test';
import { parseWorkflowQueueRequest, projectWorkflowQueue, workflowQueueContext,
  type WorkflowQueueResult, type WorkflowQueueTask } from '../src/modules/practice/workflow-queue-query.js';

const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const me = id(100), other = id(101), firm = id(102), today = '2027-02-24';
const a = id(110), b = id(111), eng1 = id(112), eng2 = id(113), eng3 = id(114);
const task = (n: number, changes: Partial<WorkflowQueueTask> = {}): WorkflowQueueTask => ({
  taskId: id(n), clientId: a, engagementId: eng1, assigneeUserId: me, dueDate: null, taskStatus: 'OPEN', onHold: false, ...changes,
});
const unwrap = <T>(result: WorkflowQueueResult<T>) => {
  if (!result.ok) throw new Error(result.message);
  return result.value;
};
const page = (raw: Record<string, unknown>, rows: readonly WorkflowQueueTask[], options: { populationComplete?: boolean; utcDay?: string } = {}) => {
  const request = unwrap(parseWorkflowQueueRequest(raw, me));
  const utcDay = options.utcDay ?? today;
  return projectWorkflowQueue(request, { actorUserId: me, today: utcDay,
    contextKey: workflowQueueContext(firm, me, request, utcDay, 'same-active-grants'), rows,
    populationComplete: options.populationComplete ?? true });
};
const ids = (rows: WorkflowQueueTask[]) => rows.map(row => row.taskId);

describe('source native workflow queue', () => {
  it('parses default and explicit filters but rejects ambiguous or malformed cursors and ownership', () => {
    expect(unwrap(parseWorkflowQueueRequest({}, me))).toMatchObject({ view: 'MY_TASKS', pageSize: 50, includeSummary: false });
    expect(unwrap(parseWorkflowQueueRequest({ view: ' team ', pageSize: '100', includeSummary: 'true',
      unassignedOnly: 'TRUE', clientFilterId: a.toUpperCase() }, me))).toMatchObject({
      view: 'TEAM', pageSize: 100, includeSummary: true, unassignedOnly: true, clientFilterId: a,
    });
    for (const raw of [{ view: 'WORKING' }, { view: ['TEAM', 'COMPLETED'] }, { pageSize: '101' }, { pageSize: '5.1' },
      { afterTaskId: id(1) }, { afterDueDate: today }, { afterContextKey: 'A'.repeat(64) }, { assigneeUserId: other },
      { view: 'TEAM', assigneeUserId: me, unassignedOnly: 'true' }, { unassignedOnly: 'true' },
      { includeSummary: 'no' }, { engagementFilterId: '00000000-0000-0000-0000-000000000000' },
      { afterTaskId: id(1), afterDueDate: '2027-02-29', afterContextKey: 'A'.repeat(64) }])
      expect(parseWorkflowQueueRequest(raw, me)).toMatchObject({ ok: false, code: 'workflow.queue-invalid' });
  });

  it('filters dates in UTC and keeps held work outside personal/actionable date views', () => {
    const rows = [
      task(1, { dueDate: '2027-02-23' }), task(2, { dueDate: today }), task(3, { dueDate: '2027-03-03' }),
      task(4, { dueDate: '2027-03-04' }), task(5, { dueDate: today, onHold: true }),
      task(6, { dueDate: today, assigneeUserId: other }), task(7, { taskStatus: 'COMPLETED', dueDate: today }),
      task(8, { taskStatus: 'CANCELLED', dueDate: today }), task(9), task(10, { taskStatus: 'IN_PROGRESS', dueDate: today }),
    ];
    expect(ids(unwrap(page({ view: 'MY_TASKS' }, rows)).tasks)).toEqual([1, 2, 10, 3, 4, 9].map(id));
    expect(ids(unwrap(page({ view: 'ON_HOLD' }, rows)).tasks)).toEqual([id(5)]);
    expect(ids(unwrap(page({ view: 'TEAM' }, rows)).tasks)).toContain(id(5));
    expect(ids(unwrap(page({ view: 'DUE_TODAY' }, rows)).tasks)).toEqual([2, 6, 10].map(id));
    expect(ids(unwrap(page({ view: 'UPCOMING' }, rows)).tasks)).toEqual([id(3)]);
    expect(ids(unwrap(page({ view: 'OVERDUE' }, rows)).tasks)).toEqual([id(1)]);
    expect(ids(unwrap(page({ view: 'COMPLETED' }, rows)).tasks)).toEqual([id(7)]);
    expect(ids(unwrap(page({ view: 'CANCELLED' }, rows)).tasks)).toEqual([id(8)]);
    expect(unwrap(page({ view: 'UPCOMING' }, [task(1, { dueDate: '9999-12-31' })], { utcDay: '9999-12-29' })).tasks).toHaveLength(1);
  });

  it('sorts by due date then ordinal GUID, null dates last, across authorized engagements', () => {
    const rows = [
      task(4, { clientId: b, engagementId: eng3 }), task(3, { engagementId: eng2, dueDate: today }),
      task(1, { dueDate: today }), task(2, { clientId: b, engagementId: eng3 }),
    ];
    const first = unwrap(page({ view: 'TEAM', pageSize: '1', includeSummary: 'true' }, rows));
    expect(ids(first.tasks)).toEqual([id(1)]);
    expect(first.hasMore).toBe(true);
    expect(first.summary).toBeNull();
    expect(first.nextCursor).toMatchObject({ taskId: id(1), dueDate: today });
    const marker = first.nextCursor;
    if (!marker) throw new Error('Expected valid cursor');
    const second = unwrap(page({ view: 'TEAM', afterTaskId: marker.taskId, afterDueDate: marker.dueDate,
      afterContextKey: marker.contextKey.toLowerCase(), pageSize: '2' }, rows));
    expect(ids(second.tasks)).toEqual([id(3), id(2)]);
    const nullDue = second.nextCursor;
    if (!nullDue) throw new Error('Expected null-date cursor');
    expect(nullDue.dueDate).toBeNull();
    const last = unwrap(page({ view: 'TEAM', afterTaskId: nullDue.taskId, afterContextKey: nullDue.contextKey }, rows));
    expect(ids(last.tasks)).toEqual([id(4)]);
    expect(last).toMatchObject({ hasMore: false, nextCursor: null, summary: null });
  });

  it('binds continuation to the exact filters, authority, principal and UTC day', () => {
    const raw = { view: 'TEAM', engagementFilterId: eng2 };
    const request = unwrap(parseWorkflowQueueRequest(raw, me));
    const proof = workflowQueueContext(firm, me, request, today, 'grant-a');
    for (const key of [
      workflowQueueContext(firm, other, request, today, 'grant-a'),
      workflowQueueContext(id(120), me, request, today, 'grant-a'),
      workflowQueueContext(firm, me, request, '2027-02-25', 'grant-a'),
      workflowQueueContext(firm, me, request, today, 'grant-b'),
      workflowQueueContext(firm, me, { ...request, clientFilterId: a }, today, 'grant-a'),
    ]) expect(key).not.toBe(proof);
    const continuation = unwrap(parseWorkflowQueueRequest({ ...raw, afterTaskId: id(1), afterContextKey: proof }, me));
    const current = workflowQueueContext(firm, me, continuation, today, 'grant-lost');
    expect(projectWorkflowQueue(continuation, { actorUserId: me, today, contextKey: current, rows: [], populationComplete: true }))
      .toMatchObject({ ok: false, code: 'workflow.queue-invalid' });
    const rows = [task(1), task(2, { engagementId: eng2, assigneeUserId: null }), task(3, { engagementId: eng2, assigneeUserId: other })];
    expect(ids(unwrap(page({ ...raw, clientFilterId: a, unassignedOnly: 'true' }, rows)).tasks)).toEqual([id(2)]);
    expect(ids(unwrap(page({ ...raw, assigneeUserId: other }, rows)).tasks)).toEqual([id(3)]);
  });

  it('never presents unsupported reviews, incomplete scopes, invalid records or duplicate tasks as a valid empty queue', () => {
    for (const view of ['WAITING_FOR_CLIENT', 'CHANGES_REQUIRED', 'UNDER_REVIEW'])
      expect(page({ view }, [])).toMatchObject({ ok: false, status: 409, code: 'workflow.queue-evidence-unsupported' });
    expect(page({}, [task(1)], { populationComplete: false })).toMatchObject({ ok: false, status: 409 });
    expect(page({}, [task(1, { taskStatus: 'IMPORTED_UNPROVEN' })])).toMatchObject({ ok: false, status: 409 });
    expect(page({}, [task(1, { dueDate: '1900-02-29' })])).toMatchObject({ ok: false, status: 409 });
    expect(page({}, [task(1), task(1, { engagementId: eng2 })])).toMatchObject({ ok: false, status: 409 });
    expect(unwrap(page({}, [])).tasks).toEqual([]);
  });
});
