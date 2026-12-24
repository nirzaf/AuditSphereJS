import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Phone, finishPortalSignIn } from './portal-sign-in.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[AC-06] a client signs in with a password and a code from their phone, and neither is enough alone', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, administrator, origin } = firm;
  Object.assign(process.env, { WEB_ORIGIN: origin, NOTIFICATION_PROVIDER: 'disabled' });
  await firm.year('2026-01-01', '2026-12-31');
  const email = 'noor@gulf.example', password = 'A long and private phrase 2027', next = 'Another private phrase 2028';
  const user = await db.portalUser.findUniqueOrThrow({ where: { email }, select: { id: true } });
  const link = async (newPhone = false) => (await ok(await administrator.post(`administration/client-logins/${firm.clientId()}/links`, { loginId: user.id, newPhone }))).value.link as string;
  const redeem = async () => server.redeemPortalInvitation((await link()).split('=')[1]!);
  const app = () => db.portalAuthenticator.findFirst({ where: { portalUserId: user.id, revokedAt: null } });
  const refused = (work: Promise<unknown>, status = 401) => assert.rejects(work, { status });
  // The next code comes 30 seconds later. This clock moves instead of waiting for it.
  let ahead = 0;
  const clock = { now: () => Date.now() + ahead, wait: async (milliseconds: number) => { ahead += milliseconds; } };
  const signIn = (code: string, secret = password) => server.loginPortalUser(email, secret, code, new Date(clock.now()));
  const step = (started: { sessionToken: string; csrfToken: string }) => server.startPortalSecondStep(started.sessionToken, started.csrfToken);

  // An abandoned set-up. Whoever saw its key can do nothing with it: the next link starts another app.
  const [seen, once] = [await redeem(), await redeem()];
  const [abandoned, started] = [await step(seen), await step(once)];
  assert.ok(!abandoned.ready && !started.ready && abandoned.key !== started.key);
  assert.deepEqual(await step(once), started);
  const [old, phone] = [new Phone(clock), new Phone(clock)];
  old.scan(abandoned.key); phone.scan(started.key);
  const choose = (session: typeof once, code: string, secret = password) => server.completePortalFirstLogin(session.sessionToken, session.csrfToken, secret, code, new Date(clock.now()));
  await refused(choose(seen, await old.code(false)), 403);
  await refused(choose(once, await old.code(false)), 403);
  await refused(choose(seen, await phone.code(false)), 403);
  // A password that is too short is refused before the code is used.
  await refused(choose(once, await phone.code(false), 'too short'), 403);
  const first = await phone.code();
  const { sessionToken } = await choose(once, first);
  assert.ok((await app())!.confirmedAt);
  assert.equal((await server.resolvePortalSession(sessionToken)).identity.email, email);
  await refused(step(once));

  // Password and code belong together, and each code works once.
  await refused(signIn(first));
  await refused(signIn(await phone.code(false), next));
  await refused(signIn(phone.wrong()));
  await refused(signIn('12345'));
  await refused(signIn('１２３４５６'));
  const code = await phone.code();
  const answers = await Promise.allSettled([signIn(code), signIn(code)]);
  assert.deepEqual(answers.map(answer => answer.status).sort(), ['fulfilled', 'rejected']);
  assert.equal((await app())!.failedCodes, 1);

  // Five wrong codes with the right password pause the codes, the right ones too, for 15 minutes. A wrong password counts nothing.
  for (let i = 0; i < 4; i++) await refused(signIn(phone.wrong()));
  await refused(signIn(phone.wrong(), next));
  assert.equal((await app())!.failedCodes, 5);
  const codes = async () => (await ok(await administrator.get(`administration/client-logins/${firm.clientId()}`))).logins[0].codes;
  assert.equal(await codes(), 'PAUSED');
  await refused(signIn(await phone.code(false)));
  assert.equal((await app())!.failedCodes, 5);
  const earlier = (failedCodes: number, minutes: number) => db.portalAuthenticator.updateMany({ where: { portalUserId: user.id, revokedAt: null }, data: { failedCodes, lastFailedAt: new Date(Date.now() - minutes * 60_000) } });
  await earlier(5, 30);
  assert.equal(await codes(), 'READY');
  await refused(signIn(phone.wrong()));
  assert.deepEqual([(await app())!.failedCodes, await codes()], [6, 'PAUSED']);
  await earlier(6, 30);
  await signIn(await phone.code());
  assert.equal((await app())!.failedCodes, 0);
  await earlier(50, 24 * 60);
  assert.equal(await codes(), 'STOPPED');
  await refused(signIn(await phone.code(false)));
  await earlier(0, 1);
  assert.equal(await db.securityEvent.count({ where: { action: 'CLIENT_LOGIN_CODES_PAUSED' } }), 1);

  // Nothing in the database makes a code. With another key of the server every app stops, and without one nobody signs in.
  const rows = JSON.stringify([await db.portalAuthenticator.findMany(), await db.securityEvent.findMany()], (_, value) => typeof value === 'bigint' ? String(value) : value);
  assert.ok(!rows.includes(started.key));
  const serverKey = process.env.PORTAL_SECOND_STEP_KEY;
  process.env.PORTAL_SECOND_STEP_KEY = 'another-key-of-the-server-0123456789';
  await refused(signIn(await phone.code(false)));
  delete process.env.PORTAL_SECOND_STEP_KEY;
  await refused(signIn(await phone.code(false)), 503);
  process.env.PORTAL_SECOND_STEP_KEY = serverKey;
  // The database itself refuses to confirm an app twice, to accept an earlier code or to bring an ended app back.
  const change = (data: object) => db.portalAuthenticator.updateMany({ where: { portalUserId: user.id }, data });
  await assert.rejects(change({ revokedAt: null }), /confirmed once, ended once/);
  const { id, lastUsedStep } = (await app())!;
  await assert.rejects(db.portalAuthenticator.update({ where: { id }, data: { lastUsedStep: lastUsedStep! - 1 } }), /confirmed once/);
  await assert.rejects(db.portalAuthenticator.update({ where: { id }, data: { confirmedAt: new Date() } }), /confirmed once/);

  // A forgotten password: the new link asks for the app the person already has.
  const again = await redeem();
  assert.deepEqual(await step(again), { ready: true });
  const reset = await finishPortalSignIn(server, again, next, phone);
  await refused(signIn(await phone.code(false)));
  assert.equal((await server.resolvePortalSession(reset.sessionToken)).identity.id, user.id);

  // The client's own page, in a real browser on the built pages.
  const browser = await uiBrowser(origin);
  if (browser) try {
    const { page, problems } = await browser.open([], true);
    const visit = async () => {
      await page.goto((await link(true)).replace(/^.*(?=\/portal)/, origin));
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      const qr = page.getByRole('img', { name: 'QR code for your sign-in app' });
      await qr.waitFor();
      assert.equal(new URL(page.url()).hash, '');
      const mine = new Phone();
      mine.scan((await page.locator('.portal-steps code').innerText()).replaceAll(' ', ''));
      await photograph(page, 'client-first-sign-in', problems);
      // The phone dropped the page while its owner looked at the app. The set-up goes on with the same key.
      await page.reload();
      await qr.waitFor();
      assert.equal((await page.locator('.portal-steps code').innerText()).replaceAll(' ', ''), mine.key);
      const enter = async (secret: string, digits: string) => { await page.getByLabel('New password').fill(secret); await page.getByLabel('Six-digit code').fill(digits); await page.getByRole('button', { name: 'Set password' }).click(); };
      await enter(password, mine.wrong());
      await page.getByRole('alert').getByText('That did not work.').waitFor();
      const digits = await mine.code();
      await enter(password, digits.slice(0, 3) + ' ' + digits.slice(3));
      await page.getByRole('status').getByText('Your sign-in is ready.').waitFor();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByLabel('Six-digit code').fill(await mine.code());
      await photograph(page, 'client-sign-in', problems);
      await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();
      await page.getByRole('link', { name: 'Open your engagement' }).click();
      await page.getByText('Please accept the terms of the portal first.').waitFor();
      assert.equal(new URL(page.url()).pathname, '/ui/portal');
    };
    await visit().catch(async error => { throw new Error(`The client sees: ${await page.locator('body').innerText()} ${problems.join('; ')}`, { cause: error }); });
    assert.deepEqual(problems, []);
  } finally { await browser.close(); }
}));
