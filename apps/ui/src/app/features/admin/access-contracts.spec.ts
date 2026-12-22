import { describe, expect, it } from 'vitest';
import { decode } from '../../core/decode';
import { engagementScope, membershipReview, accessLine, grantReview, roleReview } from './access-contracts';
import { adminOverview } from './overview';
describe('administration contracts', () => {
  it('rejects unsupported local scope kinds and incomplete grants', () => {
    const line = { grantId: crypto.randomUUID(), role: 'Staff', scopeKind: 'CLIENT', clientId: crypto.randomUUID(), engagementId: null, groupId: null,
      grantedAt: '2026-10-02T10:00:00Z', expiresAt: null, groupGrant: false };
    expect(decode(accessLine, line).scopeKind).toBe('CLIENT');
    expect(() => decode(accessLine, { ...line, scopeKind: 'GLOBAL_ADMINISTRATOR' })).toThrow();
    expect(() => decode(roleReview, { digest: 'bad', review: {} })).toThrow();
  });
  it('shows only reconciled engagement counts for the selected client', () => {
    const portalReview = (rows: ReturnType<typeof engagementScope>[], id: string, total: number | null) =>
      membershipReview(rows, id, total, 'unrevokedPortalMemberships');
    const parentId = crypto.randomUUID();
    const row = { id: crypto.randomUUID(), name: 'Review', parentId };
    const current = decode(engagementScope, { ...row, unrevokedPortalMemberships: 2 });
    const other = { ...current, id: crypto.randomUUID(), parentId: crypto.randomUUID() };
    expect(portalReview([current, other], parentId, 2)).toEqual([current]);
    expect(portalReview([other], parentId, 0)).toEqual([]);
    expect(portalReview([current], parentId, 3)).toBeNull();
    expect(portalReview([current, current], parentId, 4)).toBeNull();
    expect(portalReview([decode(engagementScope, row)], parentId, 0)).toBeNull();
    expect(portalReview([], parentId, null)).toBeNull();
    expect(() => decode(engagementScope, { ...row, unrevokedPortalMemberships: -1 })).toThrow();
  });
  it('reconciles staff separately from portal access and withholds missing or inconsistent counts', () => {
    const parentId = crypto.randomUUID();
    const row = { id: crypto.randomUUID(), name: 'Review', parentId, unrevokedPortalMemberships: 0 };
    const current = decode(engagementScope, { ...row, staffMemberships: 2 });
    const other = { ...current, id: crypto.randomUUID(), parentId: crypto.randomUUID() };
    const review = (rows: typeof current[], total: number | null) => membershipReview(rows, parentId, total, 'staffMemberships');
    expect(review([current, other], 2)).toEqual([current]);
    expect(review([current], 0)).toBeNull();
    expect(review([current, current], 4)).toBeNull();
    expect(review([decode(engagementScope, row)], 0)).toBeNull();
    expect(review([], null)).toBeNull();
    expect(review([other], 0)).toEqual([]);
    expect(() => decode(engagementScope, { ...row, staffMemberships: -1 })).toThrow();
  });
  it('keeps an unavailable portal review distinct from a confirmed zero', () => {
    const client = { clientId: crypto.randomUUID(), holders: 1 };
    const review = (fields: object) => decode(grantReview, {
      assessedAt: '2026-12-20T10:00:00Z', clients: [{ ...client, ...fields }],
    }).clients[0].unrevokedPortalMemberships;
    expect(review({})).toBeNull();
    expect(review({ unrevokedPortalMemberships: 0 })).toBe(0);
    for (const invalid of [-1, 0.5, '0']) expect(() => review({ unrevokedPortalMemberships: invalid })).toThrow();
  });
  it('keeps missing scheduled counts separate from a confirmed zero', () => {
    const client = { clientId: crypto.randomUUID(), holders: 0 };
    const read = (fields: object) => decode(grantReview, {
      assessedAt: '2026-12-21T10:00:00Z', clients: [{ ...client, ...fields }],
    }).clients[0].scheduledHolders;
    expect(read({})).toBeNull();
    expect(read({ scheduledHolders: 0 })).toBe(0);
    expect(read({ scheduledHolders: 2 })).toBe(2);
    for (const scheduledHolders of [-1, 0.5, '0']) expect(() => read({ scheduledHolders })).toThrow();
  });
  it('does not turn a connection badge into a complete capability dashboard', () => {
    expect(() => decode(adminOverview, { state: 'VERIFIED', cards: [], progress: [] })).toThrow();
  });
});
