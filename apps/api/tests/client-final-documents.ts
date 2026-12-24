import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { finishPortalSignIn, Phone } from './portal-sign-in.js';
import { photograph, uiBrowser } from './ui-browser.js';

type Server = typeof import('@auditsphere/server');
type Case = { server: Server; origin: string; scope: { firmId: string; clientId: string; engagementId: string }; administratorId: string;
  /** The contact who confirmed the receipt already, their own engagement place and sign-in. */
  first: { loginId: string; email: string; headers: Record<string, string> };
  /** A contact of the same client who works on another engagement only. */
  elsewhere: Record<string, string>; bundle: { id: string; sha256: string } };

/**
 * [R23-D08] What the contacts of a client can do between the release and the closing of the file (docs/parity D-P72):
 * they still sign in, also with a new link or phone, and find the final documents and nothing else.
 */
export async function checkClientFinalDocuments({ server, origin, scope, administratorId, first, elsewhere, bundle }: Case) {
  const { db, PORTAL_SESSION_COOKIE } = server;
  const { ClientLoginService } = await import('../../../packages/server/dist/modules/commercial/client-logins.js') as
    typeof import('../../../packages/server/src/modules/commercial/client-logins.js');
  const clock = { now: () => new Date() }, logins = new ClientLoginService(db, clock), administrator = { userId: administratorId, firmId: scope.firmId };
  await db.roleGrant.create({ data: { userId: administratorId, capability: 'PRACTICE_READ', firmId: scope.firmId, grantedBy: administratorId, grantedAt: new Date(Date.now() - 60_000), reason: 'Firm administration' } });
  const get = async (path: string, headers: Record<string, string>) => {
    const response = await fetch(origin + path, { headers });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const documents = async (headers: Record<string, string>) => { const { status, body } = await get('/api/ui/portal/bundles', headers); assert.equal(status, 200); return body['bundles'] as Array<Record<string, any>>; };
  const signedIn = ({ sessionToken, csrfToken }: { sessionToken: string; csrfToken: string }) => ({ origin, 'x-csrf-token': csrfToken, cookie: `${PORTAL_SESSION_COOKIE}=${sessionToken}; auditsphere_portal_csrf=${csrfToken}` });
  const redeem = async (link: string) => server.redeemPortalInvitation(new URL(link).hash.replace('#invitation=', ''));

  // Listed at once, before the engagement moves to its countdown.
  const [listed, ...others] = await documents(first.headers);
  assert.deepEqual([others.length, listed!['id'], listed!['sha256'], listed!['engagement'].id], [0, bundle.id, bundle.sha256, scope.engagementId]);
  assert.ok(listed!['acknowledgedAt']);
  assert.deepEqual(await documents(elsewhere), []);
  assert.equal((await get('/api/ui/portal/session', elsewhere)).status, 403);

  await db.engagement.update({ where: { id: scope.engagementId }, data: { state: 'COMPLIANCE_COUNTDOWN', version: { increment: 1 } } });
  const session = await get('/api/ui/portal/session', first.headers);
  assert.deepEqual([session.status, session.body['engagements'], 'engagementId' in session.body], [200, [], false]);
  assert.equal((await get('/api/ui/portal', first.headers)).status, 403);
  assert.deepEqual(await documents(first.headers), [listed]);

  // Two more facts of the first contact: an address book entry and, from it, a new link by e-mail after the release.
  const contact = (name: string, email: string) => db.clientContact.create({ data: { id: randomUUID(), firmId: scope.firmId, clientId: scope.clientId, name, email, role: 'AUDIT_LIAISON', createdBy: administratorId } });
  const book = { firmId: scope.firmId, clientId: scope.clientId };
  await db.portalUser.update({ where: { id: first.loginId }, data: { ...book, clientContactId: (await contact('Dana Client', first.email)).id } });
  const before = process.env['NOTIFICATION_PROVIDER'], letters: string[] = [];
  process.env['NOTIFICATION_PROVIDER'] = 'graph';
  try { await logins.link(administrator, scope.clientId, { loginId: first.loginId, newPhone: false }); }
  finally { if (before === undefined) delete process.env['NOTIFICATION_PROVIDER']; else process.env['NOTIFICATION_PROVIDER'] = before; }
  const sent = await new server.ClientLoginMailService(db, clock).deliver({ preflight: async () => undefined,
    send: async letter => { letters.push(letter.textBody); return { accepted: true as const, status: 202, receipt: 'fixture' }; } }, origin);
  assert.equal(sent.sent, 1);
  const renewed = await finishPortalSignIn(server, await redeem(/http\S+/.exec(letters[0]!)![0]), 'Final-documents-1');
  assert.deepEqual(await documents(signedIn(renewed)), [listed]);

  // A colleague with a place from before the release who never signed in, and gets a link to hand over only now.
  const { id: contactId } = await contact('Omar Client', 'omar@comp.test');
  const { id: loginId } = await db.portalUser.create({ data: { email: 'omar@comp.test', ...book, clientContactId: contactId } });
  await db.portalMembership.create({ data: { portalUserId: loginId, ...scope, advanceClearedAt: new Date(Date.now() - 60_000) } });
  const { link } = await logins.link(administrator, scope.clientId, { loginId, newPhone: false });
  const colleague = await finishPortalSignIn(server, await redeem(link!), 'Final-documents-2', new Phone());
  assert.equal((await documents(signedIn(colleague)))[0]!['acknowledgedAt'], null);
  const shown = (await logins.read(administrator, scope.clientId)).logins.find(login => login.id === loginId);
  assert.deepEqual(shown?.places.map(place => place.state), ['RELEASED']);

  const browser = await uiBrowser(origin);
  if (browser) try {
    const { page, problems } = await browser.open([
      { name: PORTAL_SESSION_COOKIE, value: colleague.sessionToken, url: origin, httpOnly: true },
      { name: 'auditsphere_portal_csrf', value: colleague.csrfToken, url: origin }]);
    const visit = async () => {
      await page.goto(origin + '/ui/portal');
      await page.getByRole('heading', { name: 'Final documents', exact: true }).waitFor();
      const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download the final documents' }).click()]);
      const hash = createHash('sha256');
      for await (const part of await download.createReadStream()) hash.update(part as Buffer);
      assert.equal(hash.digest('hex'), bundle.sha256);
      await photograph(page, 'client-final-documents', problems);
      await page.getByRole('button', { name: 'Confirm that you received' }).click();
      await page.getByText('You confirmed the receipt on').waitFor();
      assert.equal(await page.getByRole('link', { name: 'Portal account and terms' }).count(), 0);
    };
    await visit().catch(async error => { throw new Error(`The client sees: ${await page.locator('body').innerText()} ${problems.join('; ')}`, { cause: error }); });
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }

  /** The first contact's sign-in now, and what to check once the file is closed. */
  return { headers: signedIn(renewed), closed: async () => {
    for (const headers of [signedIn(renewed), signedIn(colleague)]) {
      assert.deepEqual(await documents(headers), []);
      assert.equal((await get('/api/ui/portal/session', headers)).status, 403);
    }
    await assert.rejects(logins.link(administrator, scope.clientId, { loginId, newPhone: true }),
      (error: InstanceType<Server['UiError']>) => (error.getResponse() as { code: string }).code === 'login.blocked');
  } };
}
