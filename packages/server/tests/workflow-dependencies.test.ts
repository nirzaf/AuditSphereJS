import { describe, expect, test } from 'bun:test';
import { currentCompletedBindings, hasCycle } from '../src/modules/practice/workflow-dependencies.js';

const edge = (predecessorBindingId: string, successorBindingId: string) => ({ predecessorBindingId, successorBindingId });

describe('workflow task dependencies (source WorkflowTaskDependencyQuery and WorkflowTaskCurrentnessQuery)', () => {
  test('a cycle or an edge outside the vertex set is refused', () => {
    expect(hasCycle(['a', 'b', 'c'], [edge('a', 'b'), edge('b', 'c')])).toBe(false);
    expect(hasCycle(['a', 'b', 'c'], [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')])).toBe(true);
    expect(hasCycle(['a', 'b'], [edge('a', 'z')])).toBe(true);
    expect(hasCycle([], [])).toBe(false);
  });

  test('an incomplete predecessor invalidates its whole downstream chain', () => {
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('x', 'y')];
    expect([...currentCompletedBindings(['b', 'c', 'x', 'y'], edges)].sort()).toEqual(['x', 'y']);
    expect([...currentCompletedBindings(['a', 'b', 'c'], edges)].sort()).toEqual(['a', 'b', 'c']);
    expect([...currentCompletedBindings(['a', 'c'], edges)].sort()).toEqual(['a']);
  });
});
