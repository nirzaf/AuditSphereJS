import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

type Person = { kind: 'STAFF' | 'CLIENT'; id: string; name: string; own: boolean; active: boolean; rights: string; confirmed: { by: string } | null;
  shown: { scope: string; id: string | null; team: string | null; capabilities: string[]; until: string | null }[] };

test('[R23-D08] the rights of everybody are confirmed every quarter, by an administrator and never by the person', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, colleague, finance, administrator, origin } = firm;
  const { AccessReviewService } = await import('../../../packages/server/dist/modules/microsoft365/access-review.js');
  const url = 'administration/access-review';
  const read = async (by = administrator) => await ok(await by.get(url)) as { quarter: string; dueOn: string; missed: string[]; people: Person[]; completed: Record<string, unknown>[] };
  const person = async (name: string, by = administrator) => (await read(by)).people.find(row => row.name === name);
  const confirm = (row: Person, by = administrator) => by.post(url + '/confirm', { kind: row.kind, id: row.id, rights: row.rights });
  const confirmed = async (name: string, by = administrator) => ok(await confirm((await person(name, by))!, by));
  const complete = (by = administrator) => by.post(url + '/complete', { microsoftCheck: 'Ada checked both document sites: no direct rights' });
  const refused = async (answer: Response, words: RegExp) => {
    assert.equal(answer.status, 400, await answer.clone().text());
    const { code, message } = await answer.json();
    assert.equal(code, 'review.blocked');
    assert.match(message, words);
  };
  const left = async () => (await read()).people.filter(row => !row.confirmed).map(row => row.name).sort();

  // A person of another firm never shows up here.
  const outside = { firmId: randomUUID(), userId: randomUUID() };
  await db.firm.create({ data: { id: outside.firmId, name: 'Another firm' } });
  await db.user.create({ data: { id: outside.userId, email: 'other@elsewhere.example', displayName: 'Olga Other', role: 'ADMIN' } });
  await db.roleGrant.create({ data: { userId: outside.userId, capability: 'ENGAGEMENT_READ', firmId: outside.firmId, grantedBy: outside.userId, reason: 'firm-wide' } });

  // The activated engagement has a team, and its liaison has a login.
  const { engagementId } = await firm.year('2026-01-01', '2026-12-31');
  const start = await read();
  assert.deepEqual(start.people.map(row => [row.kind, row.name]), [['STAFF', 'Ada Admin'], ['STAFF', 'Casey Colleague'], ['STAFF', 'Chris Checker'],
    ['STAFF', 'Fay Finance'], ['STAFF', 'Pat Partner'], ['CLIENT', 'Noor Haddad']]);
  assert.deepEqual([start.missed, start.completed, start.people.filter(row => row.own).map(row => row.name)], [[], [], ['Ada Admin']]);
  const pat = start.people.find(row => row.name === 'Pat Partner')!;
  assert.equal(pat.shown[0]!.scope, 'FIRM');
  assert.ok(pat.shown[0]!.capabilities.includes('RISK_PARTNER_CLEAR'));
  assert.ok(pat.shown.some(right => right.scope === 'ENGAGEMENT' && right.id === engagementId && right.team), JSON.stringify(pat.shown));
  assert.deepEqual(start.people.at(-1)!.shown.map(right => right.id), [engagementId]);

  // Only a firm-wide administrator reads or decides.
  await failure(await partner.get(url), 403, 'scope.denied');
  await failure(await confirm(pat, partner), 403, 'scope.denied');
  await failure(await complete(partner), 403, 'scope.denied');
  await failure(await administrator.post(url + '/complete', { microsoftCheck: ' ' }), 400, 'request.invalid');

  await refused(await confirm(start.people.find(row => row.own)!), /Another administrator/);
  for (const name of ['Casey Colleague', 'Chris Checker', 'Fay Finance', 'Pat Partner', 'Noor Haddad']) await confirmed(name);
  await confirmed('Pat Partner');
  assert.equal(await db.accessReviewConfirmation.count({ where: { firmId } }), 5);
  assert.deepEqual(await left(), ['Ada Admin']);
  await refused(await complete(), /one person/);

  // A right that is added asks for another look, one that ends does not. What was shown before cannot be confirmed any more.
  const fay = (await person('Fay Finance'))!;
  const grant = await db.roleGrant.create({ data: { userId: finance.id, capability: 'ENGAGEMENT_READ', firmId, clientId: firm.clientId(), grantedBy: administrator.id, reason: 'helps with offers' } });
  assert.deepEqual(await left(), ['Ada Admin', 'Fay Finance']);
  await refused(await confirm(fay), /have changed/);
  await ok(await administrator.post('administration/access/revoke', { grantId: grant.id, reviewed: true, groupGrant: false, reason: 'Not needed any more' }));
  const less = await db.roleGrant.findFirstOrThrow({ where: { userId: finance.id, capability: 'PRACTICE_READ' } });
  await db.roleGrant.update({ where: { id: less.id }, data: { revokedAt: new Date(), revokedBy: administrator.id } });
  assert.deepEqual(await left(), ['Ada Admin']);
  // A disabled account keeps its rights until they are taken away, so it stays on the list.
  await db.user.update({ where: { id: colleague.id }, data: { active: false } });
  assert.deepEqual([(await person('Casey Colleague'))!.active, !!(await person('Casey Colleague'))!.confirmed], [false, true]);

  // A second administrator confirms the first, and is confirmed in return on the page.
  const second = await firm.staff('Bea Backup', 'ADMIN', ['ENGAGEMENT_READ']);
  await confirmed('Ada Admin', second);
  assert.deepEqual(await left(), ['Bea Backup']);

  const browser = await uiBrowser(origin);
  if (browser) try {
    const { sessionToken } = await server.createStaffSession(administrator.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    await page.goto(origin + '/ui/app/administration');
    await page.getByText(/^6 of 7 people confirmed for quarter/).waitFor();
    await page.getByRole('link', { name: 'Review access rights' }).click();
    const bea = page.getByRole('article', { name: 'Bea Backup' });
    await bea.getByText('The whole firm: Engagement read').waitFor();
    await photograph(page, 'access-review', problems);
    await bea.getByRole('button', { name: 'Confirm the rights of Bea Backup' }).click();
    await bea.getByText(/^Confirmed by Ada Admin on /).waitFor();
    await page.getByLabel('Who checked the rights in Microsoft 365, and what was found?').fill('Ada checked both document sites: no direct rights');
    await page.getByRole('button', { name: 'Complete the review' }).click();
    await page.getByText(/^Completed by Ada Admin on .+: 6 staff and 1 client contacts\./).waitFor();
    await photograph(page, 'access-review-complete', problems);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); } else {
    await confirmed('Bea Backup');
    await ok(await complete());
  }

  const { quarter, completed, missed } = await read();
  assert.deepEqual([missed, completed.map(({ at: _at, ...review }) => review)], [[], [{ quarter, staff: 6, clientLogins: 1, by: 'Ada Admin',
    microsoftCheck: 'Ada checked both document sites: no direct rights' }]]);
  assert.deepEqual((await db.securityEvent.findMany({ where: { action: { startsWith: 'ACCESS_REVIEW_' } } })).map(row => row.action).sort().slice(0, 2), ['ACCESS_REVIEW_COMPLETED', 'ACCESS_REVIEW_CONFIRMED']);

  // The record is final, for the database owner too.
  await refused(await complete(), /is complete/);
  await refused(await confirm(pat), /is complete/);
  await assert.rejects(db.accessReview.updateMany({ data: { staff: 1 } }), /never changed/);
  await assert.rejects(db.accessReviewConfirmation.deleteMany(), /never changed/);
  const row = { firmId, quarter, rights: ['ROLE ADMIN'], confirmedAt: new Date() };
  await assert.rejects(db.accessReviewConfirmation.create({ data: { ...row, userId: partner.id, confirmedBy: administrator.id } }), /is complete/);
  await assert.rejects(db.accessReviewConfirmation.create({ data: { ...row, firmId: outside.firmId, userId: partner.id, confirmedBy: partner.id } }), /access_review_not_own_rights/);
  await assert.rejects(db.accessReviewConfirmation.create({ data: { ...row, firmId: outside.firmId, quarter: '2020-Q1', userId: partner.id, confirmedBy: administrator.id } }), /access_review_confirmed_in_quarter/);

  // The next quarter starts at midnight in Doha. Everybody is open again, and what nobody reviewed stays visible.
  const year = Number(quarter.slice(0, 4)), at = (instant: string) => new AccessReviewService(db, { now: () => new Date(instant) }).read(administrator.actor);
  await db.firm.update({ where: { id: firmId }, data: { createdAt: new Date(`${year}-12-31T00:00:00Z`) } });
  const last = await at(`${year + 1}-12-31T20:59:00Z`), next = await at(`${year + 1}-12-31T21:00:00Z`);
  const quarters = [4, 3, 2, 1].map(number => `${year + 1}-Q${number}`);
  assert.deepEqual([last.quarter, last.dueOn, last.missed], [`${year + 1}-Q4`, `${year + 1}-12-31`, quarters.slice(1)]);
  assert.deepEqual([next.quarter, next.dueOn, next.missed, next.people.some(row => row.confirmed)], [`${year + 2}-Q1`, `${year + 2}-03-31`, quarters, false]);
}));
