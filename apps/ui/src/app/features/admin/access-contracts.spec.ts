import { describe, expect, it } from 'vitest';
import { decode } from '../../core/decode';
import { accessLine, grantReview, roleReview } from './access-contracts';
import { adminOverview } from './overview';
describe('administration contracts', () => {
  it('rejects unsupported local scope kinds and incomplete grants', () => {
    const line = { grantId: crypto.randomUUID(), role: 'Staff', scopeKind: 'CLIENT', clientId: crypto.randomUUID(), engagementId: null, groupId: null,
      grantedAt: '2026-10-02T10:00:00Z', expiresAt: null, groupGrant: false };
    expect(decode(accessLine, line).scopeKind).toBe('CLIENT');
    expect(() => decode(accessLine, { ...line, scopeKind: 'GLOBAL_ADMINISTRATOR' })).toThrow();
    expect(() => decode(roleReview, { digest: 'bad', review: {} })).toThrow();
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
