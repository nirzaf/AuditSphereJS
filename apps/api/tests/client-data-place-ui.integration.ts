import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[R23-D08] client data leaves Qatar only with the approval of the Partner, and the engagement letter tells the client', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, finance, administrator, origin } = firm;
  const { unzip } = await import('../../../packages/server/dist/platform/docx.js');
  const url = 'commercial-settings/data-place';
  const abroad = { version: 1, outsideQatar: true, place: 'Frankfurt, Germany', provider: 'A cloud company', reason: 'No provider in Qatar offers this database', approved: true };
  const words = async (id: string) => {
    const { bytes } = await db.commercialDocument.findUniqueOrThrow({ where: { id } });
    return new TextDecoder().decode(unzip(bytes)!.get('word/document.xml')!);
  };

  // The fixture recorded a place in Qatar, so the first letter has nothing to tell.
  await firm.year('2026-01-01', '2026-12-31');
  const first = await db.commercialDocument.findFirstOrThrow({ where: { firmId, kind: 'ENGAGEMENT_LETTER' }, include: { clientDataPlace: true } });
  assert.equal(first.clientDataPlace!.version, 1);
  assert.ok(!(await words(first.id)).includes('Where your information is kept'));
  assert.deepEqual((await ok(await partner.get(url))).outdatedLetters, []);
  const documents = () => partner.get(`proposals/${first.proposalId}/documents`).then(ok);
  const amend = (letterSha256: string, id: string) => partner.post(`proposals/${first.proposalId}/documents/${id}/amendment`, { letterSha256, reason: 'Client data moves to another place', changes: {} });
  await failure(await amend(first.sha256Hex, first.id), 400, 'request.invalid');

  // Only the Partner approves, with a reason, on what is recorded now.
  for (const person of [finance, administrator]) {
    await failure(await person.get(url), 403, 'scope.denied');
    await failure(await person.post(url, abroad), 403, 'scope.denied');
  }
  for (const wrong of [{ ...abroad, reason: null }, { ...abroad, reason: ' ' }, { ...abroad, approved: false }, { ...abroad, outsideQatar: false }, { ...abroad, provider: '' }, {}])
    await failure(await partner.post(url, wrong), 400, 'request.invalid');
  await failure(await partner.post(url, { ...abroad, version: 0 }), 409, 'revision.stale');

  const browser = await uiBrowser(origin);
  if (browser) try {
    const { sessionToken } = await server.createStaffSession(partner.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    await page.goto(origin + '/ui/app/practice/commercial-settings');
    const place = page.locator('audit-data-place');
    await place.getByText('In Qatar: Doha, Qatar, with Own server room.').waitFor();
    await place.getByLabel('Is client data kept in Qatar?').selectOption('OUT');
    await place.getByLabel('City and country of each place').fill(abroad.place);
    await place.getByLabel('Who keeps it there').fill(abroad.provider);
    await place.getByLabel('Why it cannot stay in Qatar').fill(abroad.reason);
    await place.getByLabel('As Partner I approve this.').check();
    await place.getByRole('button', { name: 'Approve' }).click();
    await place.getByText(`Outside Qatar: ${abroad.place}, with ${abroad.provider}.`).waitFor();
    await place.scrollIntoViewIfNeeded();
    await photograph(page, 'client-data-place', problems);
    await place.getByRole('link', { name: 'Gulf Trading WLL, 2026-01-01 to 2026-12-31' }).click();
    await page.getByText('Amend accepted letter').click();
    await page.getByText('Client data is kept elsewhere now.').waitFor();
    assert.deepEqual(problems, []);
  } finally { await browser.close(); } else await ok(await partner.post(url, abroad));

  const now = await ok(await partner.get(url));
  assert.deepEqual([now.current.version, now.current.outsideQatar, now.current.reason, now.current.approvedBy], [2, true, abroad.reason, 'Pat Partner']);
  assert.deepEqual(now.outdatedLetters, [{ proposalId: first.proposalId, clientName: 'Gulf Trading WLL', periodStart: '2026-01-01', periodEnd: '2026-12-31' }]);
  // Saying the same again records nothing.
  assert.equal((await ok(await partner.post(url, { ...abroad, version: 2 }))).value.version, 2);
  assert.equal((await db.securityEvent.findMany({ where: { action: 'CLIENT_DATA_PLACE_APPROVED' } })).length, 1);

  // The client learns it from an amended letter, although no term changed.
  assert.equal((await documents()).dataPlaceNews, true);
  const { id } = await ok(await amend(first.sha256Hex, first.id));
  assert.ok((await words(id)).includes('We keep the information you give us outside Qatar: Frankfurt, Germany. It is kept by A cloud company. The Partner has approved this.'));
  assert.equal((await documents()).dataPlaceNews, false);
  assert.deepEqual((await ok(await partner.get(url))).outdatedLetters, []);

  // The record is final, for the database owner too, and data outside Qatar never goes without a reason.
  await assert.rejects(db.clientDataPlace.updateMany({ data: { outsideQatar: false, reason: null } }), /never changed/);
  await assert.rejects(db.clientDataPlace.deleteMany(), /never changed/);
  await assert.rejects(db.clientDataPlace.create({ data: { firmId, version: 3, outsideQatar: true, place: 'Paris, France', provider: 'Someone', approvedBy: partner.id, approvedAt: new Date() } }), /client_data_place_reason/);
}));
