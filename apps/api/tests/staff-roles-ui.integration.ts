import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[D33] an administrator gives people their role, changes it and ends all access of somebody who leaves', { timeout: 240_000 }, () => withYearlyClient(async firm => {
  const { db, ok, failure, administrator, partner, origin } = firm;
  const ask = (userId: string, role: string, changes: object = {}) => ({ userId, role, scopeKind: 'FIRM_WIDE', clientId: null, engagementId: null, groupId: null, replacesGrantId: null,
    effectiveFrom: null, expiresAt: null, reason: 'Decided by the Partners', confirmScopeExpansion: false, ...changes });
  const preview = async (request: object) => (await ok(await administrator.post('administration/access/preview', request))).value;
  const assign = async (request: object) => {
    const { digest } = await preview(request);
    return administrator.post('administration/access/assign', { request: { ...request, confirmScopeExpansion: true }, reviewDigest: digest, reviewed: true });
  };
  const roleOf = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id }, select: { role: true } })).role;
  const rights = async (userId: string) => (await db.roleGrant.findMany({ where: { userId, revokedAt: null }, select: { capability: true } })).map(row => row.capability).sort();

  // The fixture brought everybody in this way. The role is the ceiling, and each role has its own rights.
  assert.deepEqual([await roleOf(partner.id), await roleOf(firm.finance.id), await roleOf(firm.checker.id)], ['APPROVER', 'BILLING', 'BILLING']);
  for (const right of ['COMMERCIAL_MANAGE', 'RISK_PARTNER_CLEAR', 'FIELDWORK_FINALIZE', 'ENGAGEMENT_READ']) assert.ok((await rights(partner.id)).includes(right), right);
  assert.ok(!(await rights(partner.id)).includes('EQR_DECIDE'));
  assert.deepEqual(await rights(firm.finance.id), ['PRACTICE_MANAGE', 'PRACTICE_READ']);
  assert.deepEqual(await rights(firm.checker.id), ['PRACTICE_POST', 'PRACTICE_READ', 'PRACTICE_REOPEN_PERIOD']);

  // Staff becomes a manager. The same request again gives the same answer and changes nothing.
  const mia = await firm.hire('Mia Manager', 'Staff');
  assert.equal(await roleOf(mia.id), 'PREPARER');
  const promotion = ask(mia.id, 'Manager'), { review, digest } = await preview(promotion);
  assert.deepEqual(review.blockingReasons, []);
  assert.ok(review.addedCapabilities.includes('FIELDWORK_FINALIZE'));
  assert.match(review.warnings[1], /changes from staff to manager/);
  const command = { request: { ...promotion, confirmScopeExpansion: true }, reviewDigest: digest, reviewed: true };
  const first = await ok(await administrator.post('administration/access/assign', command));
  assert.deepEqual(await ok(await administrator.post('administration/access/assign', command)), first);
  assert.equal(await roleOf(mia.id), 'REVIEWER');
  assert.equal(await db.securityEvent.count({ where: { action: 'STAFF_ROLE_CHANGED', detail: { path: ['targetUserId'], equals: mia.id } } }), 1);
  // Everybody signs in again after a change of rights.
  assert.equal((await mia.get('portfolio')).status, 401);
  await failure(await assign(promotion), 400, 'roles.blocked');

  // What does not fit the new role has to end first. Finance does not manage and review the same money, and nobody changes themself.
  const blocked = async (request: object) => (await preview(request)).review.blockingReasons;
  assert.deepEqual(await blocked(ask(mia.id, 'Staff')), ['End the access that does not fit the role staff first.', 'This grant already exists. Select it for replacement to change expiry.']);
  assert.match((await blocked(ask(mia.id, 'Administrator')))[0], /does not fit the role administrator/);
  assert.match((await blocked(ask(firm.finance.id, 'FinanceReviewer')))[0], /Separate finance management and review/);
  assert.match((await blocked(ask(mia.id, 'RelationshipManager')))[0], /This role is not used here/);
  assert.ok((await blocked(ask(administrator.id, 'Partner'))).includes('Another administrator must change your access.'));
  await failure(await partner.post('administration/access/preview', promotion), 403, 'scope.denied');
  // Somebody who also works for another firm keeps their role.
  const other = await db.firm.create({ data: { name: 'Another firm' } });
  await db.roleGrant.create({ data: { firmId: other.id, userId: mia.id, capability: 'ENGAGEMENT_READ', grantedBy: mia.id, reason: 'Works there too' } });
  assert.ok((await blocked(ask(mia.id, 'Partner'))).some((reason: string) => reason.startsWith('This person also works for another firm')));

  const browser = await uiBrowser(origin);
  if (browser) try {
    const { sessionToken } = await firm.server.createStaffSession(administrator.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: firm.server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    await page.goto(`${origin}/ui/app/administration/users`);
    const card = page.locator('section', { has: page.getByRole('heading', { name: 'Casey Colleague' }) });
    await card.getByText(/^Partner · Firm-wide · \d+ rights$/).waitFor();
    await card.getByRole('button', { name: 'Assign role and scope' }).click();
    await page.getByLabel('Role', { exact: true }).selectOption({ label: 'Quality Partner' });
    await page.getByLabel('Reason').fill('Named by the Partners');
    await page.getByRole('button', { name: 'Review proposed access' }).click();
    await page.getByRole('checkbox', { name: /I reviewed the proposed access/ }).check();
    await photograph(page, 'staff-roles', problems);
    await page.getByRole('button', { name: 'Assign reviewed access', exact: true }).click();
    await card.getByText(/^Partner · Firm-wide · \d+ rights$/).waitFor();
    // Casey leaves: one step ends everything.
    await card.getByRole('button', { name: 'End all access of Casey Colleague' }).click();
    await page.getByLabel('Reason').fill('Left the firm today');
    await page.getByRole('checkbox', { name: /confirm the end of their access/ }).check();
    await page.getByRole('button', { name: 'End all access', exact: true }).click();
    // Casey stays on the list, because the work of the past keeps the name, and holds nothing any more.
    await card.getByText('No active grants').waitFor();
    assert.equal(await card.getByRole('button', { name: 'End all access of Casey Colleague' }).count(), 0);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }
  else await ok(await administrator.post('administration/access/end', { userId: firm.colleague.id, reviewed: true, reason: 'Left the firm today' }));
  assert.deepEqual(await rights(firm.colleague.id), []);
  await failure(await firm.colleague.get('portfolio'), 401, 'session.unavailable');

  const end = (userId: string, body: object = {}) => administrator.post('administration/access/end', { userId, reviewed: true, reason: 'Left the firm today', ...body });
  await failure(await end(administrator.id), 400, 'roles.self-admin-change');
  await failure(await end(mia.id, { reviewed: false }), 400, 'review.required');
  await failure(await end(randomUUID()), 403, 'scope.denied');
  await failure(await partner.post('administration/access/end', { userId: mia.id, reviewed: true, reason: 'Not their job' }), 403, 'scope.denied');
  // Only this firm's rights end.
  const { ended } = (await ok(await end(mia.id))).value;
  assert.ok(ended > 10);
  assert.deepEqual(await rights(mia.id), ['ENGAGEMENT_READ']);
  assert.deepEqual((await ok(await end(mia.id))).value, { ended: 0 });
}));
