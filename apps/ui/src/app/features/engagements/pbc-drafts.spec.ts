import { describe, expect, it } from 'vitest';
import { decodePbcDraftWorkspace, pbcDraftCommand } from './pbc-drafts';

const engagementId = '11111111-1111-4111-8111-111111111111';
const member = '22222222-2222-4222-8222-222222222222';
const owner = '33333333-3333-4333-8333-333333333333';
const reviewer = '44444444-4444-4444-8444-444444444444';
const reviewBasis = 'a'.repeat(64);
const workspace = { engagementId, periodStart: '2026-01-01', periodEnd: '2026-12-31', reviewBasis,
  clientOwners: [{ membershipId: member, id: owner, email: 'owner@example.test' }],
  reviewers: [{ id: reviewer, name: 'Reviewer' }], drafts: [] };
const fields = { objective: ' Bank statements ', format: ' PDF ', member, reviewer, due: '2026-10-15' };

describe('native unsent PBC drafts', () => {
  it('binds the reviewed command to the scoped membership, reviewer, review basis and explicit date', () => {
    expect(pbcDraftCommand(decodePbcDraftWorkspace(workspace, ''), fields)).toEqual({
      expectedReviewBasis: reviewBasis, objective: 'Bank statements', requestedFormat: 'PDF',
      clientMembershipId: member, clientOwnerUserId: owner, reviewerUserId: reviewer, dueDate: '2026-10-15', reviewed: true,
    });
  });
  it.each([{ due: '' }, { due: '2026-02-30' }, { member: owner }, { reviewer: owner }, { format: ' ' }, { objective: ' ' }])(
    'refuses an unsupported or incomplete selection without guessing (%j)', input => {
      expect(pbcDraftCommand(decodePbcDraftWorkspace(workspace, ''), { ...fields, ...input })).toBeNull();
    });
  it('refuses to present a server-sent request as an unsent draft', () => {
    const row = { id: owner, requestId: member, objective: 'Statements', requestedFormat: 'PDF', dueDate: '2026-10-15',
      clientOwnerUserId: owner, reviewerUserId: reviewer, state: 'OPEN', revision: '1', contentHash: reviewBasis, createdAt: '2026-10-01T00:00:00Z' };
    expect(() => decodePbcDraftWorkspace({ ...workspace, drafts: [row] }, '')).toThrow(/DRAFT/);
    expect(() => decodePbcDraftWorkspace({ ...workspace, reviewBasis: reviewBasis.toUpperCase() }, '')).toThrow(/lowercase SHA-256/);
  });
});
