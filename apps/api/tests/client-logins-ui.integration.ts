import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Phone, finishPortalSignIn } from './portal-sign-in.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
type Mail = { recipients: { email: string }[]; subject: string; textBody: string; keepNoCopy?: boolean };

test('[AC-06] a client contact gets a login of their own, renews it, and loses it when the firm ends it', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, administrator, origin } = firm;
  Object.assign(process.env, { WEB_ORIGIN: origin, NOTIFICATION_PROVIDER: 'graph' });
  const password = 'A long and private phrase 2027', next = 'Another private phrase 2028';

  // The mail service of the test: it can be unreachable before or during the sending.
  const mails: Mail[] = [];
  let mailService: 'up' | 'no token' | 'cut off' | 'refuses' = 'up';
  const provider = {
    preflight: async () => { if (mailService === 'no token') throw new Error('no token'); },
    send: async (mail: Mail) => {
      if (mailService === 'refuses') throw Object.assign(new Error('refused'), { code: 'GRAPH_HTTP_403', definite: true });
      mails.push(mail);
      if (mailService === 'cut off') throw new Error('connection lost');
      return { accepted: true as const, status: 202, receipt: 'accepted-' + mails.length };
    },
  };
  const deliver = () => new server.ClientLoginMailService(db, new server.SystemClock()).deliver(provider);
  const pass = (outcome: object) => ({ sent: 0, refused: 0, unknown: 0, deferred: 0, ...outcome });
  /** Sends the one link that waits and answers its code. */
  const mailed = async (to: string) => {
    assert.deepEqual(await deliver(), pass({ sent: 1 }));
    const mail = mails.at(-1)!;
    assert.deepEqual([mail.recipients, mail.keepNoCopy], [[{ email: to }], true]);
    return new RegExp(`${origin}/portal#invitation=([0-9a-f]{64})\\n`).exec(mail.textBody)![1]!;
  };

  // The client's side. The public sign-in routes take eight requests a minute from one address, so only the first link uses them.
  const auth = (path: string, body: object, headers: object = {}) => fetch(`${origin}/api/v1/portal/auth/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, ...headers }, body: JSON.stringify(body) });
  const cookies = async (answer: Response) => {
    assert.ok(answer.ok, await answer.clone().text());
    const pairs = answer.headers.getSetCookie().map(value => value.split(';')[0]!);
    return { cookie: pairs.join('; '), 'x-csrf-token': pairs.find(value => value.startsWith('auditsphere_portal_csrf='))!.split('=')[1]! };
  };
  const portal = (headers: { cookie: string }) => () => fetch(`${origin}/api/ui/portal/session`, { headers });
  const noorsPhone = new Phone(), monasPhone = new Phone();
  /** Uses a link, sets up the sign-in app if there is none yet, and chooses a password. */
  const join = async (token: string, secret: string, phone = noorsPhone) => {
    const { sessionToken } = await finishPortalSignIn(server, await server.redeemPortalInvitation(token), secret, phone);
    return { portal: portal({ cookie: `auditsphere_portal_session=${sessionToken}` }) };
  };
  const unusable = (token: string) => assert.rejects(server.redeemPortalInvitation(token), { status: 401 });
  const cannotSignIn = async (secret: string) => assert.rejects(server.loginPortalUser('noor@gulf.example', secret, await noorsPhone.code(false)), { status: 401 });

  const clientLogins = () => `administration/client-logins/${firm.clientId()}`;
  const list = async () => ok(await administrator.get(clientLogins()));
  const login = async (email: string) => (await list()).logins.find((row: { email: string }) => row.email === email);
  const change = async (path: 'places' | 'links' | 'end', body: object) => (await ok(await administrator.post(`${clientLogins()}/${path}`, body))).value;
  const link = (loginId: string, newPhone = false) => ({ loginId, newPhone });
  const refusal = async (path: string, body: object, words: RegExp) => {
    const answer = await administrator.post(`${clientLogins()}/${path}`, body);
    assert.equal(answer.status, 400, await answer.clone().text());
    const { code, message } = await answer.json();
    assert.equal(code, 'login.blocked');
    assert.match(message, words);
  };

  // The paid advance activates the engagement, which opens the main contact's login and asks for one link.
  const first = await firm.year('2026-01-01', '2026-12-31');
  const contacts: Record<string, string> = Object.fromEntries((await list()).contacts.map((row: { id: string; name: string }) => [row.name, row.id]));
  const noor = await login('noor@gulf.example');
  assert.deepEqual([noor.state, noor.contactId, noor.link.state, noor.lastSignInAt, noor.places.map((row: { engagementId: string; state: string }) => [row.engagementId, row.state])],
    ['NO_PASSWORD', contacts['Noor Haddad'], 'QUEUED', null, [[first.engagementId, 'OPEN']]]);
  assert.equal((await list()).logins.length, 1);
  await failure(await partner.get(clientLogins()), 403, 'scope.denied');
  await failure(await partner.post(clientLogins() + '/links', link(noor.id)), 403, 'scope.denied');
  await failure(await administrator.get('administration/client-logins/' + randomUUID()), 404, 'not.found');

  // Without a mail token nothing is sent and the link keeps waiting. Asking again does not make a second one.
  mailService = 'no token';
  assert.deepEqual(await deliver(), pass({ deferred: 1 }));
  assert.deepEqual(await change('links', link(noor.id)), { link: null, validUntil: null });
  mailService = 'up';
  const [one, two] = [await mailed('noor@gulf.example'), await deliver()];
  assert.deepEqual(two, pass({}));
  assert.match(mails[0]!.textBody, /Pat & Partners works with Gulf Trading WLL/);
  // The database keeps the digest of the code and nowhere the code itself.
  const stored = await db.portalCredentialToken.findUniqueOrThrow({ where: { tokenHash: sha256(one) } });
  assert.equal(stored.portalUserId, noor.id);
  assert.ok(!JSON.stringify([await db.clientLoginLink.findMany(), await db.securityEvent.findMany(), await db.portalCredentialToken.findMany()], (_, value) => typeof value === 'bigint' ? String(value) : value).includes(one));
  assert.deepEqual([(await login('noor@gulf.example')).link.state, (await login('noor@gulf.example')).linkValidUntil], ['SENT', stored.expiresAt.toISOString()]);

  // Noor sets up the sign-in app and chooses a password. The link works once.
  const once = await cookies(await auth('invitations/redeem', { token: one }));
  const app = await auth('second-step', {}, once);
  assert.equal(app.headers.get('cache-control'), 'no-store');
  const { ready, key, uri } = await app.json();
  assert.deepEqual([ready, uri], [false, `otpauth://totp/AuditSphere%20client%20portal%3Anoor%40gulf.example?secret=${key}&issuer=AuditSphere%20client%20portal`]);
  noorsPhone.scan(key);
  const desk = { portal: portal(await cookies(await auth('first-password', { password, code: await noorsPhone.code() }, once))) };
  assert.equal((await ok(await desk.portal())).engagementId, first.engagementId);
  assert.equal((await auth('invitations/redeem', { token: one })).status, 401);
  const active = await login('noor@gulf.example');
  assert.deepEqual([active.state, active.linkValidUntil], ['ACTIVE', null]);
  assert.ok(!JSON.stringify(await list()).includes('passwordHash'));

  // A forgotten password. The app on the phone stays in use, so whoever reads the e-mail cannot get in with the link alone.
  // A new link replaces the one before it, and the new password ends every earlier sign-in.
  await change('links', link(noor.id));
  const lost = await mailed('noor@gulf.example');
  mailService = 'cut off';
  await change('links', link(noor.id));
  assert.deepEqual(await deliver(), pass({ unknown: 1 }));
  assert.equal((await login('noor@gulf.example')).link.state, 'UNKNOWN');
  assert.deepEqual(await deliver(), pass({}));
  await unusable(lost);
  mailService = 'refuses';
  await change('links', link(noor.id));
  assert.deepEqual(await deliver(), pass({ refused: 1 }));
  assert.deepEqual([(await login('noor@gulf.example')).link.state, (await login('noor@gulf.example')).link.code], ['REFUSED', 'GRAPH_HTTP_403']);
  mailService = 'up';
  await change('links', link(noor.id));
  assert.equal((await desk.portal()).status, 200);
  const renewed = await join(await mailed('noor@gulf.example'), next);
  await failure(await desk.portal(), 401, 'session.unavailable');
  await cannotSignIn(password);

  // A second contact, for the same engagement. An address opens one company only, and the refusal does not name the other one.
  const mona = { contactId: contacts['Mona Saleh'], engagementId: first.engagementId };
  const elsewhere = await db.client.create({ data: { firmId, name: 'Falcon Holding WLL', legalName: 'Falcon Holding WLL' } });
  const sameAddress = await db.clientContact.create({ data: { firmId, clientId: elsewhere.id, name: 'Mona Saleh', email: 'Mona@gulf.example', contactRole: 'Director', createdBy: partner.id } });
  const taken = await db.portalUser.create({ data: { email: 'mona@gulf.example', firmId, clientId: elsewhere.id, clientContactId: sameAddress.id } });
  const refused = await administrator.post(clientLogins() + '/places', mona);
  assert.equal(refused.status, 400);
  assert.doesNotMatch(await refused.clone().text(), /Falcon/);
  assert.match((await refused.json()).message, /already uses this e-mail address/);
  await assert.rejects(db.portalMembership.create({ data: { firmId, clientId: firm.clientId(), engagementId: first.engagementId, portalUserId: taken.id } }), /one company/);
  await db.portalUser.delete({ where: { id: taken.id } });
  // A login from before logins named their contact joins the contact with its address.
  const older = await db.portalUser.create({ data: { email: 'mona@gulf.example' } });
  const [answer, again] = [await change('places', mona), await change('places', mona)];
  assert.deepEqual([answer, again.loginId], [{ loginId: older.id, link: 'EMAILED' }, older.id]);
  assert.equal(await db.portalMembership.count({ where: { portalUserId: answer.loginId } }), 1);
  const phone = await join(await mailed('mona@gulf.example'), password, monasPhone);
  assert.equal((await phone.portal()).status, 200);
  await failure(await administrator.post(clientLogins() + '/places', { ...mona, engagementId: randomUUID() }), 409, 'revision.stale');

  // Ending one engagement leaves the login; it opens nothing any more, so a link is refused.
  const place = (await login('mona@gulf.example')).places[0];
  await failure(await administrator.post(clientLogins() + '/end', { loginId: answer.loginId, place: { id: place.id, version: place.version + 1 }, reason: 'Moved to another team' }), 409, 'revision.stale');
  await change('end', { loginId: answer.loginId, place: { id: place.id, version: place.version }, reason: 'Moved to another team' });
  assert.notEqual((await phone.portal()).status, 200);
  assert.equal((await login('mona@gulf.example')).state, 'ACTIVE');
  await refusal('links', link(answer.loginId), /no open engagement/);

  // Ending the whole login signs Noor out at once, and no password or link of before works again.
  await change('links', link(noor.id));
  await change('end', { loginId: noor.id, place: null, reason: 'Noor left the company' });
  assert.deepEqual(await deliver(), pass({}));
  await failure(await renewed.portal(), 401, 'session.unavailable');
  await cannotSignIn(next);
  assert.deepEqual([(await login('noor@gulf.example')).state, (await login('noor@gulf.example')).link.state], ['ENDED', 'WITHDRAWN']);
  await failure(await administrator.post(clientLogins() + '/links', link(noor.id)), 409, 'revision.stale');

  // Opened again, it is the same login and needs a new password.
  assert.deepEqual(await change('places', { contactId: contacts['Noor Haddad'], engagementId: first.engagementId }), { loginId: noor.id, link: 'EMAILED' });
  await cannotSignIn(next);
  const afresh = await join(await mailed('noor@gulf.example'), password);
  assert.equal((await afresh.portal()).status, 200);
  assert.notEqual(noorsPhone.key, key);

  // A lost phone: Noor is signed out, and neither the password nor a link that is still on its way helps whoever has the phone.
  await change('links', link(noor.id));
  const onItsWay = await mailed('noor@gulf.example'), stolen = noorsPhone.key;
  assert.deepEqual(await change('links', link(noor.id, true)), { link: null, validUntil: null });
  await failure(await afresh.portal(), 401, 'session.unavailable');
  await unusable(onItsWay);
  await cannotSignIn(password);
  assert.equal((await login('noor@gulf.example')).state, 'NO_PASSWORD');
  const back = await join(await mailed('noor@gulf.example'), password);
  assert.equal((await back.portal()).status, 200);
  assert.notEqual(noorsPhone.key, stolen);

  // Next year's engagement joins the same login. Its owner has a password, so no link goes out.
  const second = await firm.year('2027-01-01', '2027-12-31');
  assert.deepEqual((await ok(await back.portal())).engagements.map((row: { id: string }) => row.id), [second.engagementId, first.engagementId]);
  assert.deepEqual(await deliver(), pass({}));

  // A firm that sends no e-mail from here sees the link once, to hand it over.
  process.env.NOTIFICATION_PROVIDER = 'disabled';
  const shown = await change('links', link(noor.id));
  assert.ok(shown.link.startsWith(origin + '/portal#invitation='));
  assert.ok(!JSON.stringify(await list()).includes(shown.link.split('=')[1]));
  assert.equal((await login('noor@gulf.example')).linkValidUntil, shown.validUntil);

  // The administrator's page, in a real browser on the built interface.
  let code: string = shown.link.split('=')[1];
  const browser = await uiBrowser(origin);
  if (browser) try {
    const { sessionToken } = await server.createStaffSession(administrator.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    const screen = async () => {
      await page.goto(origin + '/ui/app/administration/users');
      await page.getByLabel('Client', { exact: true }).selectOption({ label: 'Gulf Trading WLL' });
      const card = page.getByRole('article', { name: 'Noor Haddad' });
      await card.getByText('noor@gulf.example · Active').waitFor();
      await card.getByRole('button', { name: 'Show a new sign-in link for noor@gulf.example' }).click();
      const shownLink = page.getByRole('region', { name: 'Sign-in link for noor@gulf.example' }).locator('code');
      await shownLink.waitFor();
      await unusable(code);
      await card.getByRole('button', { name: 'New phone for noor@gulf.example' }).click();
      await card.getByRole('button', { name: 'Show a link for a new phone' }).click();
      await card.getByText('noor@gulf.example · Sign-in not set up yet').waitFor();
      const [, newest] = (await shownLink.innerText()).split('=');
      await photograph(page, 'client-logins', problems);
      await page.getByRole('button', { name: 'Hide link' }).click();
      await page.getByLabel('Contact', { exact: true }).selectOption({ label: 'Mona Saleh · mona@gulf.example' });
      await page.getByLabel('Engagement', { exact: true }).selectOption(second.engagementId);
      await page.getByRole('button', { name: 'Open login', exact: true }).click();
      await page.getByRole('article', { name: 'Mona Saleh' }).getByText('2027-01-01 to 2027-12-31 · Open').waitFor();
      await page.getByRole('button', { name: 'End the login mona@gulf.example' }).click();
      await page.getByLabel('Reason', { exact: true }).last().fill('Mona has no part in the audit');
      await page.getByRole('button', { name: 'End login', exact: true }).last().click();
      await page.getByRole('article', { name: 'Mona Saleh' }).getByText('mona@gulf.example · Ended').waitFor();
      return newest!;
    };
    code = await screen().catch(async error => { throw new Error(`Client logins shows: ${await page.locator('body').innerText()} ${problems.join('; ')}`, { cause: error }); });
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }

  const last = await join(code, next);
  assert.equal((await last.portal()).status, 200);

  // A contact who gets another address may be another person: the login under the earlier address ends with the change.
  const maintenance = `clients/${firm.clientId()}/contacts/${contacts['Noor Haddad']}/maintenance`;
  const edit = async (fields: object) => {
    const { reviewBasis, contact } = await ok(await partner.get(maintenance));
    const changed = { requestId: randomUUID(), reviewBasis, contact: { ...contact, ...fields } };
    const { requestHash } = (await ok(await partner.post(`${maintenance}/preview`, changed))).value;
    await ok(await partner.post(maintenance, { ...changed, reviewed: true, expectedRequestHash: requestHash }));
  };
  await edit({ phone: '+974 4000 1111' });
  assert.equal((await login('noor@gulf.example')).state, 'ACTIVE');
  await edit({ email: 'noor.haddad@gulf.example' });
  assert.equal((await login('noor@gulf.example')).state, 'ENDED');
  await failure(await last.portal(), 401, 'session.unavailable');

  // A contact who is no longer active cannot sign in, although nobody ended the login.
  const opened = await change('places', { contactId: contacts['Noor Haddad'], engagementId: second.engagementId });
  assert.notEqual(opened.loginId, noor.id);
  await edit({ isActive: false, primary: false });
  assert.equal((await login('noor.haddad@gulf.example')).state, 'CONTACT_INACTIVE');
  await failure(await administrator.post(clientLogins() + '/links', link(opened.loginId)), 409, 'revision.stale');

  // Every step is in the security record, with the person who took it.
  const events = await db.securityEvent.groupBy({ by: ['action', 'actorId'], where: { action: { startsWith: 'CLIENT_LOGIN' } }, _count: true });
  const count = (action: string, actorId: string) => events.find(row => row.action === action && row.actorId === actorId)?._count ?? 0;
  assert.equal(count('CLIENT_LOGIN_OPENED', partner.id), 2);
  assert.equal(count('CLIENT_LOGIN_ENDED', partner.id), 1);
  assert.equal(count('CLIENT_LOGIN_PLACE_ENDED', administrator.id), 1);
  assert.ok(count('CLIENT_LOGIN_APP_ENDED', administrator.id) >= 1);
  assert.ok(count('CLIENT_LOGIN_LINK_SHOWN', administrator.id) >= 1);
}));
