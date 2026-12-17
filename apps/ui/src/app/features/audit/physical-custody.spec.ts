import { describe, expect, it } from 'vitest';
import { custodyDetail, custodyList } from './physical-custody';

describe('Scoped physical custody', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const actor = '10000000-0000-4000-8000-000000000002';
  const moveId = '10000000-0000-4000-8000-000000000003';
  const registeredId = '10000000-0000-4000-8000-000000000004';
  const createdAt = '2026-07-15T12:00:00Z';
  const scope = { nativePhysicalCustodyOnly: true, engagementId: id, canManage: true, page: 0, hasMore: false };
  const item = { id, fileIndex: 'X-1', boxReference: 'Synthetic Box', location: 'Archive cabinet',
    description: 'Recorded custody', revision: '2', createdAt, createdByUserId: actor };
  const movements = [
    { id: moveId, revision: '2', fromLocation: 'Intake', toLocation: 'Archive cabinet', reason: 'Moved from the fieldwork page', movedByUserId: actor, movedAt: createdAt },
    { id: registeredId, revision: '1', fromLocation: null, toLocation: 'Intake', reason: 'Registered', movedByUserId: actor, movedAt: createdAt },
  ];
  it('requires the native capability and exact positive revisions', () => {
    expect(custodyList({ ...scope, items: [item] }, 'rows').items).toEqual([item]);
    expect(() => custodyList({ ...scope, nativePhysicalCustodyOnly: false, items: [item] }, 'rows')).toThrow();
    expect(() => custodyList({ ...scope, items: [{ ...item, revision: '0' }] }, 'rows')).toThrow();
  });
  it('requires distinct real procedure links under the explicit restricted read capability', () => {
    const link = { id: actor, procedureId: moveId, code: 'MANUAL-SYN', title: 'Read files', linkedAt: createdAt };
    expect(custodyDetail({ ...scope, item, movements }, 'detail').procedureLinks).toBeNull();
    expect(custodyDetail({ ...scope, item, movements, nativePhysicalProcedureLinks: true, procedureLinks: [link] }, 'detail')
      .procedureLinks).toEqual([link]);
    expect(() => custodyDetail({ ...scope, item, movements, procedureLinks: [link] }, 'detail')).toThrow();
    expect(() => custodyDetail({ ...scope, item, movements, nativePhysicalProcedureLinks: true,
      procedureLinks: [link, { ...link, id }] }, 'detail')).toThrow();
  });
  it('rejects missing or contradictory movement history', () => {
    expect(custodyDetail({ ...scope, item, movements }, 'detail').movements).toEqual(movements);
    expect(() => custodyDetail({ ...scope, item, movements: movements.slice(0, 1) }, 'detail')).toThrow();
    expect(() => custodyDetail({ ...scope, item: { ...item, location: 'Other' }, movements }, 'detail')).toThrow();
    expect(() => custodyDetail({ ...scope, item, movements: [...movements].reverse() }, 'detail')).toThrow();
  });
});
