import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photograph, uiBrowser } from './ui-browser.js';
import { withYearlyClient } from './yearly-engagement-fixture.js';

test('[D33] a Partner switches automatic invoice drafts on and off, and the worker follows without a restart', { timeout: 280_000 }, () => withYearlyClient(async firm => {
  const { server, db, ok, failure, firmId, partner, colleague, finance, checker, administrator, origin } = firm;
  const url = 'finance/automatic-invoices';
  const order = (financeUserId: string | null, version: number, more: object = {}) => ({ version, financeUserId, reason: 'Fewer late invoices', approved: true, ...more });
  const policies = async () => (await server.standingPolicies(db)).map(({ financeUserId, approverUserId }) => [financeUserId, approverUserId]);

  // Off by default. Finance reads it, only a firm-wide Partner decides, and never in their own name.
  assert.deepEqual(await policies(), []);
  const first = await ok(await partner.get(url));
  assert.deepEqual([first.version, first.enabled, first.canApprove, first.managers], [0, false, true, [{ userId: finance.id, name: 'Fay Finance' }]]);
  assert.deepEqual([(await ok(await finance.get(url))).canApprove, (await ok(await checker.get(url))).managers], [false, []]);
  await failure(await administrator.get(url), 403, 'scope.denied');
  for (const person of [finance, administrator]) await failure(await person.post(url, order(finance.id, 0)), 403, 'scope.denied');
  await failure(await partner.post(url, order(partner.id, 0)), 400, 'invoice-order.refused');
  await failure(await partner.post(url, order(checker.id, 0)), 400, 'invoice-order.refused');
  for (const wrong of [{ approved: false }, { reason: ' ' }, { financeUserId: 'someone' }, { extra: 1 }]) await failure(await partner.post(url, order(finance.id, 0, wrong)), 400, 'request.invalid');
  await failure(await partner.post(url, order(finance.id, 2)), 409, 'revision.stale');

  const browser = await uiBrowser(origin);
  if (browser) try {
    const { sessionToken } = await server.createStaffSession(partner.id);
    const { page, problems } = await browser.open([
      { name: 'auditsphere_session', value: sessionToken, url: origin, httpOnly: true, sameSite: 'Lax' },
      { name: 'XSRF-TOKEN', value: server.staffXsrfToken(sessionToken), url: origin, sameSite: 'Lax' },
    ]);
    await page.goto(origin + '/ui/app/finance/invoice-accounting');
    const panel = page.locator('audit-automatic-invoices');
    await panel.getByText('Off. Finance drafts each invoice.').waitFor();
    await panel.getByLabel('Draft invoices in the name of').selectOption({ label: 'Fay Finance' });
    await panel.getByLabel('Reason').fill('Fewer late invoices');
    await panel.getByLabel('As Partner I approve this.').check();
    await panel.getByRole('button', { name: 'Approve' }).click();
    await panel.getByText('On, in the name of Fay Finance.').waitFor();
    await panel.scrollIntoViewIfNeeded();
    await photograph(page, 'automatic-invoices', problems);
    assert.deepEqual(problems, []);
  } finally { await browser.close(); } else await ok(await partner.post(url, order(finance.id, 0)));
  assert.deepEqual(await policies(), [[finance.id, partner.id]]);

  // The worker's pass drafts the advance of an accepted letter, as Finance would.
  const { proposalId } = await (async () => {
    const opportunityId = await firm.opportunity('2026-01-01', '2026-12-31');
    await firm.accept({ opportunityId });
    const { proposalId, documentInput } = await firm.proposal(opportunityId, '2026-01-01', '2026-12-31');
    await firm.letter(proposalId, documentInput);
    return { proposalId };
  })();
  const discovery = server.feeInvoiceDiscovery(), [policy] = await server.standingPolicies(db);
  assert.equal(await discovery.enqueue(policy!), 1);
  assert.deepEqual(await server.runFeeInvoiceDrafts(policy!), { completed: 1, blocked: 0, retried: 0 });
  const agreement = await db.engagementFeeAgreement.findFirstOrThrow({ where: { proposalId }, include: { milestones: true } });
  const invoice = await db.billingInvoice.findFirstOrThrow({ where: { firmId } });
  assert.deepEqual([invoice.status, invoice.createdByUserId, agreement.milestones.find(item => item.kind === 'ADVANCE')!.invoiceId], ['DRAFT', finance.id, invoice.id]);

  // When the approving Partner loses the right, nothing more is drafted, and another Partner approves again.
  await db.roleGrant.updateMany({ where: { userId: finance.id, capability: 'PRACTICE_MANAGE' }, data: { revokedAt: new Date(), revokedBy: administrator.id } });
  assert.deepEqual([(await ok(await partner.get(url))).working, await discovery.enqueue(policy!)], [false, 0]);
  await ok(await colleague.post(url, order(null, 1, { reason: 'Finance changes hands' })));
  assert.deepEqual(await policies(), []);
  const last = await ok(await finance.get(url).then(response => response.status === 200 ? response : checker.get(url)));
  assert.deepEqual([last.enabled, last.latest.approvedBy, last.latest.reason], [false, 'Casey Colleague', 'Finance changes hands']);
  assert.deepEqual((await db.securityEvent.findMany({ where: { action: { startsWith: 'AUTOMATIC_FEE_INVOICES' } }, orderBy: { createdAt: 'asc' } })).map(row => row.action), ['AUTOMATIC_FEE_INVOICES_ON', 'AUTOMATIC_FEE_INVOICES_OFF']);
  await assert.rejects(db.feeInvoiceStandingOrder.updateMany({ data: { financeUserId: finance.id } }), /never changed/);
  await assert.rejects(db.feeInvoiceStandingOrder.deleteMany(), /never changed/);
}));
