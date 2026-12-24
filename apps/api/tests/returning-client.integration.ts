import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[AC-06] a new client gets its first engagement and a returning client opens the next one, through the application', { timeout: 240_000 }, () => withYearlyClient(async firm => {
  const { db, ok, failure, partner, colleague, finance } = firm;
  const period = { serviceRoute: 'FinancialStatementAudit', periodStart: '2026-01-01', periodEnd: '2026-12-31' };
  const stage = async (engagementId: string) => (await ok(await partner.get(`engagements/${engagementId}/lifecycle`))).summary.canonicalStage;
  const page = async () => ok(await partner.get(`clients/${firm.clientId()}`));
  const choices = () => `portfolio/context-choices?clientId=${firm.clientId()}`;

  const first = await firm.year(period.periodStart, period.periodEnd, async engagementId => {
    // Nobody is on a team of this client yet. Whoever prepares it works from its page and sees what still needs a partner.
    const { canManageContacts, canCreateEngagement, contacts, engagements, withoutApprover } = await page();
    assert.deepEqual([canManageContacts, canCreateEngagement, contacts.length, engagements], [true, true, 2, []]);
    assert.deepEqual(withoutApprover, [{ id: engagementId, ...period }]);
    // The bar above the page names the client and offers no engagement to switch to.
    const { clientName, canOpenClient, items } = await ok(await partner.get(choices()));
    assert.deepEqual([clientName, canOpenClient, items], [firm.legalName, true, []]);
    // The engagement itself opens to its team alone, and nobody puts themself on it.
    await failure(await partner.get(`engagements/${engagementId}`), 403, 'scope.denied');
    await failure(await partner.post(`engagements/${engagementId}/staffing`, { userId: partner.id, level: 'ENGAGEMENT_PARTNER', reviewedClientSiteAccess: true }), 403, 'scope.denied');
    assert.deepEqual((await ok(await partner.get(`engagements/${engagementId}/partner`))).candidates, [{ userId: colleague.id, name: 'Casey Colleague', problem: 'CERTIFICATION' }]);
    for (const path of [`engagements/${engagementId}/partner`, choices()]) await failure(await finance.get(path), 403, 'scope.denied');
  });
  assert.equal(await stage(first.engagementId), 'PORTAL_ACTIVE_PLANNING');

  // R23-D08: from the first team on the client's files belong to that team, also for the colleague who chose its partner.
  const { engagements, withoutApprover } = await page();
  assert.deepEqual([engagements.map((row: { id: string }) => row.id), withoutApprover], [[first.engagementId], []]);
  const client = `clients/${firm.clientId()}`;
  for (const path of [client, `${client}/contact-creation`, `${client}/routings`, `${client}/engagement-creation`, choices(), `engagements/${first.engagementId}`])
    await failure(await colleague.get(path), 403, 'scope.denied');
  assert.equal((await ok(await colleague.get(`engagements/${first.engagementId}/partner`))).partner, 'Pat Partner');

  // Every accepted offer has its own record of whom to invite to the client portal, and its engagement opens it.
  const second = await firm.year('2027-01-01', '2027-12-31');
  assert.equal(await stage(second.engagementId), 'PORTAL_ACTIVE_PLANNING');
  assert.deepEqual(await db.clientPortalIntent.findMany({ where: { clientId: firm.clientId() }, orderBy: { createdAt: 'asc' },
    select: { sourceProposalId: true, activatedEngagementId: true, state: true, recipientEmail: true } }), [first, second].map(year => ({
      sourceProposalId: year.proposalId, activatedEngagementId: year.engagementId, state: 'READY_TO_INVITE', recipientEmail: 'noor@gulf.example' })));
  // Migration 202612240002 reads the proposal of an earlier activation from this retained evidence.
  const { evidence } = await db.engagementActivation.findUniqueOrThrow({ where: { engagementId: second.engagementId } });
  assert.equal((evidence as { state: { commercial: { proposalId: string } } }).state.commercial.proposalId, second.proposalId);
}));
