import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { prerequisiteEvidence } from './question-evidence-fixture.js';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
/** Sets the firm's portal terms and answers the digest a client accepts. */
function publishTerms(version: string, text: string) {
  Object.assign(process.env, { NATIVE_PORTAL_TERMS_VERSION: version, NATIVE_PORTAL_TERMS_TEXT: text, NATIVE_PORTAL_TERMS_SHA256: sha256(text) });
  return sha256(text);
}

test('[AC-06] a client contact with two open engagements chooses between them in the portal', { timeout: 240_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, origin } = firm;
  Object.assign(process.env, { WEB_ORIGIN: origin, NATIVE_PBC_PDF_STAGING_ENABLED: 'true' });
  const terms = publishTerms('2026-1', 'Use the portal for this engagement only.');
  const periods = [['2026-01-01', '2026-12-31'], ['2027-01-01', '2027-12-31']] as const;
  const first = await firm.year(...periods[0]), second = await firm.year(...periods[1]);
  const scope = { firmId, clientId: firm.clientId() };

  // Nothing in the application creates a client's login yet, so the test gives Noor a place on each engagement.
  const email = 'noor@gulf.example', password = 'A long and private phrase 2027';
  const { id: portalUserId } = await db.portalUser.create({ data: { email } });
  const place = async (engagementId: string) => {
    const { activatedAt } = await db.engagementActivation.findUniqueOrThrow({ where: { engagementId } });
    return (await db.portalMembership.create({ data: { ...scope, portalUserId, engagementId, advanceClearedAt: activatedAt } })).id;
  };
  const places = { [first.engagementId]: await place(first.engagementId), [second.engagementId]: await place(second.engagementId) };

  const window = ({ sessionToken, csrfToken }: { sessionToken: string; csrfToken: string }) => {
    const cookie = `auditsphere_portal_session=${sessionToken}; auditsphere_portal_csrf=${csrfToken}`;
    const get = (path: string) => fetch(`${origin}/api/ui/portal${path}`, { headers: { cookie } });
    const post = (path: string, body: object, csrf = csrfToken) => fetch(`${origin}/api/ui/portal${path}`, {
      method: 'POST', headers: { cookie, origin, 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return {
      sessionToken, csrfToken, get, post,
      session: async () => ok(await get('/session')),
      open: (engagementId: string) => post('/session/engagement', { engagementId }),
      terms: async () => { const { available, completed } = await ok(await get('/first-sign-in')); return { available, completed }; },
      accept: (engagementId: string, termsDigest = terms) => post('/first-sign-in', { acknowledged: true, termsDigest, engagementId }),
      requests: async () => (await ok(await get('?page=0&pageSize=10'))).requests.map((row: { id: string }) => row.id),
    };
  };
  /** One more sign-in, in a real browser on the built interface. */
  const onScreen = async (name: string, visit: (page: Page) => Promise<void>) => {
    const browser = await uiBrowser(origin);
    if (!browser) return;
    try {
      const { sessionToken, csrfToken } = await server.loginPortalUser(email, password);
      const { page, problems } = await browser.open([
        { name: 'auditsphere_portal_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
        { name: 'auditsphere_portal_csrf', value: csrfToken, url: origin, sameSite: 'Lax' },
      ]);
      await visit(page).catch(async error => { throw new Error(`${name} shows: ${await page.locator('body').innerText()} ${problems.join('; ')}`, { cause: error }); });
      await photograph(page, name, problems);
      assert.deepEqual(problems, []);
    } finally { await browser.close(); }
  };
  const { token } = await server.issuePortalInvitation(places[first.engagementId]!);
  const once = await server.redeemPortalInvitation(token);
  const desk = window(await server.completePortalFirstLogin(once.sessionToken, once.csrfToken, password));
  const pending = { available: true, completed: false }, accepted = { available: false, completed: true };

  // The portal opens with the engagement that was opened last, and names both.
  const { engagementId, engagements } = await desk.session();
  assert.equal(engagementId, second.engagementId);
  assert.deepEqual(engagements, [second, first].map((year, index) => ({ id: year.engagementId, clientName: firm.legalName,
    serviceRoute: 'FinancialStatementAudit', periodStart: periods[1 - index]![0], periodEnd: periods[1 - index]![1] })));
  assert.deepEqual(await desk.terms(), pending);
  assert.deepEqual(await ok(await desk.accept(second.engagementId)), { value: true });
  assert.deepEqual(await desk.terms(), accepted);

  // Noor changes to the other year. Its terms are still to be accepted, and not from a window that shows the first one.
  await failure(await desk.open(randomUUID()), 403, 'access.denied');
  await failure(await desk.post('/session/engagement', { engagementId: 'last year' }), 400, 'request.invalid');
  await failure(await desk.post('/session/engagement', { engagementId: first.engagementId }, 'f'.repeat(64)), 401, 'session.unavailable');
  assert.equal((await desk.session()).engagementId, second.engagementId);
  assert.deepEqual(await ok(await desk.open(first.engagementId)), { value: true });
  assert.equal((await desk.session()).engagementId, first.engagementId);
  assert.deepEqual(await desk.terms(), pending);
  await failure(await desk.get(''), 403, 'scope.denied');
  await failure(await desk.accept(second.engagementId), 409, 'revision.stale');

  // A read that overlaps with the change is repeated for the engagement that is open now, and never for a third one.
  const { portalFinanceSnapshot } = await import('../../../packages/server/dist/platform/portal-auth.js');
  const overlapping = async (changes: number) => {
    const read: string[] = [];
    const shown = await portalFinanceSnapshot(desk.sessionToken, async (_, [grant]) => {
      read.push(grant!.engagementId);
      if (read.length <= changes) await ok(await desk.open(grant!.engagementId === first.engagementId ? second.engagementId : first.engagementId));
      return grant!.engagementId;
    });
    return [shown, read];
  };
  assert.deepEqual(await overlapping(1), [second.engagementId, [first.engagementId, second.engagementId]]);
  await assert.rejects(overlapping(2), { status: 403 });
  await ok(await desk.open(first.engagementId));

  // The choice belongs to one sign-in. Accepting the same terms on two devices at once is one acceptance.
  const phone = window(await server.loginPortalUser(email, password));
  assert.deepEqual([(await phone.session()).engagementId, await phone.terms()], [second.engagementId, accepted]);
  await ok(await phone.open(first.engagementId));
  for (const answer of await Promise.all([desk, phone].map(device => device.accept(first.engagementId)))) assert.deepEqual(await ok(answer), { value: true });
  assert.deepEqual((await db.portalFirstSignInReceipt.findMany({ where: { portalUserId }, orderBy: { completedAt: 'asc' } })).map(row => row.membershipId),
    [places[second.engagementId], places[first.engagementId]]);
  await ok(await phone.open(second.engagementId));

  // Staff share a request on each engagement, whichever one Noor has open.
  const associate = await firm.staff('Wes Associate', 'PREPARER', ['ENGAGEMENT_READ', 'FIELDWORK_WRITE']);
  await db.roleGrant.createMany({ data: ['REVIEW_RESOLVE', 'NATIVE_PBC_PUBLISH', 'NATIVE_PBC_STAGE_PDF'].map(capability => ({
    firmId, userId: partner.id, capability, grantedBy: partner.id, reason: 'firm-wide' })) });
  const reviewed = async (person: typeof partner, preview: string, path: string, body: object): Promise<string> => {
    const draft = { ...body, requestId: randomUUID(), reviewed: false };
    const { reviewBasis, requestHash } = (await ok(await person.post(preview, draft))).value;
    return (await ok(await person.post(path, { ...draft, reviewed: true, reviewBasis, expectedRequestHash: requestHash }))).value;
  };
  async function share(engagement: string, description: string): Promise<string> {
    const base = `engagements/${engagement}`, membershipId = places[engagement]!;
    await db.membership.create({ data: { ...scope, engagementId: engagement, userId: associate.id, role: 'PREPARER' } });
    assert.deepEqual((await ok(await associate.get(`${base}/pbc`))).clientOwners, [{ id: portalUserId, membershipId, name: email }]);
    const fields = { description, clientOwnerId: portalUserId, membershipId, reviewerId: partner.id, dueDate: '2027-03-31', requestedFormat: 'PDF' };
    const proposal = `${base}/native-shared-pbc-proposals`;
    const proposalId = await reviewed(associate, `${proposal}/preview`, proposal, fields);
    return reviewed(partner, `${base}/native-shared-pbc-publication/preview`, `${base}/pbc`, { ...fields, proposalId });
  }
  const older = await share(first.engagementId, 'Bank confirmation for 2026.');
  const newer = await share(second.engagementId, 'Bank confirmation for 2027.');
  assert.deepEqual([await desk.requests(), await phone.requests()], [[older], [newer]]);
  await failure(await desk.get(`/requests/${newer}`), 403, 'scope.denied');
  assert.equal((await ok(await phone.get(`/requests/${newer}`))).id, newer);
  const label = (index: 0 | 1) => `Financial Statement Audit · ${periods[index].join(' to ')}`;
  const letter = (year: string) => prerequisiteEvidence(firmId, scope.clientId, partner.id, `bank confirmation ${year}`).content;
  await onScreen('portal-engagement-switch', async page => {
    await page.goto(`${origin}/ui/portal`);
    // The list and the upload work while the firm takes documents.
    await page.getByRole('link', { name: 'Bank confirmation for 2027.' }).click();
    await page.getByLabel('Exact PDF for local staging').setInputFiles({ name: 'bank 2027.pdf', mimeType: 'application/pdf', buffer: Buffer.from(letter('2027')) });
    await page.getByRole('checkbox', { name: 'I reviewed this exact PDF and request for local staging.' }).check();
    await page.getByRole('button', { name: 'Start reviewed local PDF staging' }).click();
    await page.getByText('All local bytes are recorded. The assigned reviewer must verify them.').waitFor();
    await page.getByRole('link', { name: 'Back to client portal' }).click();
    await page.getByRole('link', { name: 'Portal account and terms' }).click();
    await page.getByText('Exact portal terms acceptance is recorded.').waitFor();
    const bar = page.getByRole('region', { name: 'Current engagement' });
    await bar.getByText(label(1), { exact: true }).waitFor();
    await bar.getByLabel('Switch to').selectOption({ label: label(0) });
    await bar.getByRole('button', { name: 'Open engagement' }).click();
    await page.getByRole('link', { name: 'Bank confirmation for 2026.' }).waitFor();
    await bar.locator('.context-summary').getByText(label(0), { exact: true }).waitFor();
    assert.deepEqual([new URL(page.url()).pathname, await page.getByRole('link', { name: 'Bank confirmation for 2027.' }).count()], ['/ui/portal', 0]);
  });

  // An upload that has started finishes after Noor changes to the other engagement in the same browser.
  const pdf = letter('2026'), half = pdf.byteLength >> 1;
  const start = await desk.post(`/requests/${older}/uploads`, { requestId: randomUUID(), fileName: 'bank.pdf', contentType: 'application/pdf',
    byteCount: String(pdf.byteLength), sha256: sha256(pdf) });
  const { uploadIntentId, capability } = (await ok(start)).value;
  const transport = start.headers.getSetCookie().find(value => value.startsWith('auditsphere_pbc_pdf_transport='))!.split(';', 1)[0]!;
  const send = async (index: number, offset: number, part: Uint8Array<ArrayBuffer>) => ok(await fetch(`${origin}/api/pbc/uploads/${uploadIntentId}/chunks/${index}`, {
    method: 'POST', body: part, headers: { origin, cookie: `${transport}; auditsphere_portal_csrf=${desk.csrfToken}`, 'x-csrf-token': desk.csrfToken,
      'content-type': 'application/octet-stream', 'x-upload-offset': String(offset), 'x-content-sha256': sha256(part), 'x-pbc-upload-capability': capability } }));
  await send(0, 0, pdf.slice(0, half));
  await ok(await desk.open(second.engagementId));
  assert.deepEqual(await desk.requests(), [newer]);
  await send(1, half, pdf.slice(half));
  const { localPdfUpload } = (await ok(await partner.get(`engagements/${first.engagementId}/pbc`))).requests[0];
  await ok(await partner.post(`pbc-uploads/${uploadIntentId}/complete`, { declaredSha256: sha256(pdf), expectedRevision: localPdfUpload.revision, reviewed: true }));

  // A new text is accepted again for each engagement. What was shared under the earlier text is shared again.
  const newTerms = publishTerms('2027-1', 'Use the portal for this engagement only. Keep your password private.');
  assert.deepEqual(await desk.terms(), pending);
  await failure(await desk.accept(second.engagementId, terms), 409, 'revision.stale');
  assert.deepEqual(await ok(await desk.accept(second.engagementId, newTerms)), { value: true });
  assert.deepEqual([await desk.terms(), await desk.requests()], [accepted, []]);
  await onScreen('portal-engagement-terms', async page => {
    await page.goto(`${origin}/ui/portal`);
    await page.getByText('No current text requests assigned to your portal membership on this page.').waitFor();
    await page.getByRole('button', { name: 'Open engagement' }).click();
    await page.getByRole('link', { name: 'Review exact portal terms' }).click();
    await page.getByText('You accept these terms separately for each of your engagements.').waitFor();
    await page.getByRole('checkbox', { name: 'I have read and accept these exact portal terms.' }).check();
    await page.getByRole('button', { name: 'Accept exact portal terms' }).click();
    await page.getByText('Exact portal terms acceptance is recorded.').waitFor();
  });

  // When Noor's place on the engagement they have open ends, the portal shows the one that is left.
  await db.portalMembership.update({ where: { id: places[second.engagementId] }, data: { revokedAt: new Date(), version: { increment: 1 } } });
  const left = await desk.session();
  assert.deepEqual([left.engagementId, left.engagements.map((row: { id: string }) => row.id)], [first.engagementId, [first.engagementId]]);
  await failure(await desk.open(second.engagementId), 403, 'access.denied');
}));
