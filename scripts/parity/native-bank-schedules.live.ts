import { expect, test, type Route } from '@playwright/test';
import { bankBrowser, bankFixture, fixtureGuid } from './native-bank-browser-fixture.ts';

const limitations = { nativeBankReconciliationOnly: true, openingVerified: false,
  statementExternallyVerified: false, bankConfirmationEligible: false, currency: 'QAR' };

test('retains and independently approves the two distinct bank closing control schedules', async ({ browser }) => {
  test.setTimeout(90_000);
  const origin = bankFixture('ORIGIN'), engagementId = bankFixture('ENGAGEMENT_ID'), periodId = bankFixture('PERIOD_ID');
  const accountCode = bankFixture('ACCOUNT_CODE'), asOfDate = bankFixture('AS_OF_DATE');
  const statementAccountReference = bankFixture('STATEMENT_ACCOUNT_REFERENCE'), csv = Buffer.from(bankFixture('STATEMENT_CSV_BASE64'), 'base64');
  expect(fixtureGuid.test(periodId) && !!accountCode && !!statementAccountReference && csv.length > 0).toBe(true);
  const api = '/api/ui/engagements/' + engagementId + '/native-bank-schedules';
  const href = origin + '/ui/app/engagements/' + engagementId + '/audit-fieldwork/bank-closing-controls';
  const approvals: string[] = [], originals = new Map<string, string>(), authors = new Set<string>(), reviewers = new Set<string>();
  const seen = new Map<string, {action: string; requestHash: string; scheduleId?: string}>();
  let lost = false, recovered = false, posts = 0;
  const routeApi = (actor: 'PREPARER' | 'REVIEWER') => async (route: Route, url: URL, actorSession:{userId:string;generation:string}) => {
    const req = route.request(), path = url.pathname;
    if (req.method() === 'GET' && path===api) {expect(url.search).toBe('');return route.continue();}
    expect(req.method() === 'GET' ? path.startsWith(api + '/receipts/') : [api, api + '/preview'].includes(path)).toBe(true);
    const res = await route.fetch({ maxRetries: 0, maxRedirects: 0 }); expect(res.ok()).toBe(true);
    const data = await res.json();
    if (req.method() === 'GET') {
      const receipt = data.receipt, entry = seen.get(receipt.requestId);
      expect(data.found).toBe(true);expect(entry).toBeDefined();
      expect(receipt.actorUserId).toBe(actorSession.userId);expect(receipt.actorEpoch).toBe(actorSession.generation);
      expect(receipt).toMatchObject({ ...limitations, requestHash: entry?.requestHash, action: entry?.action, scheduleId: entry?.scheduleId });
      expect([...url.searchParams]).toEqual([['requestHash',entry?.requestHash]]);
      if (actor === 'PREPARER') authors.add(receipt.actorUserId); else reviewers.add(receipt.actorUserId);
      if (receipt.action === 'PREPARE_LEDGER') recovered = true;
      return route.fulfill({ response: res });
    }
    expect(req.method()).toBe('POST'); posts++;
    const body = req.postDataJSON(), value = data.value;
    if (path.endsWith('/preview')) {
      expect(value).toMatchObject({ ...limitations, action: body.action, requestId: body.requestId, engagementId,
        schedule: { periodId, accountCode, asOfDate, currency: 'QAR', signedControlTotal: '100000.000000' } });
      expect(value.fields.statementCsvBase64).toBeUndefined();
      seen.set(body.requestId, { action: body.action, requestHash: value.requestHash });
    } else {
      const entry = seen.get(body.requestId);
      expect(entry?.requestHash).toBe(body.expectedRequestHash);
      expect(body.reviewed).toBe(true);
      expect(fixtureGuid.test(value.scheduleId)).toBe(true);
      if (!entry) throw new Error('No original preview');
      expect(entry.scheduleId).toBeUndefined();
      entry.scheduleId = value.scheduleId;
      if (actor === 'PREPARER') originals.set(body.action, value.scheduleId);
      else approvals.push(value.scheduleId);
      if (body.action === 'PREPARE_LEDGER') { expect(lost).toBe(false); lost = true; return route.abort(); }
    }
    return route.fulfill({ response: res });
  };
  const maker = await bankBrowser(browser, 'PREPARER', routeApi('PREPARER'));
  const reviewer = await bankBrowser(browser, 'REVIEWER', routeApi('REVIEWER'));
  try {
    const m = await maker.newPage(); await m.goto(href);
    await m.getByLabel('Eligible period').selectOption(periodId);
    await m.getByLabel('Control account').selectOption(accountCode);
    await m.getByRole('button', { name: 'Preview ledger closing control' }).click();
    await m.getByRole('checkbox', { name: /I reviewed this exact schedule/ }).check();
    await m.getByRole('button', { name: 'Record this source schedule' }).click();
    await expect.poll(() => lost).toBe(true);
    await m.getByRole('button', { name: 'Check original schedule receipt' }).click();
    await expect(m.getByText('Source schedule receipt verified.', { exact: true })).toBeVisible();
    await m.getByLabel('Statement account reference').fill(statementAccountReference);
    await m.getByLabel('Local bank statement CSV').setInputFiles({name:'synthetic-bank-controls.csv',mimeType:'text/csv',buffer:csv});
    await m.getByRole('button', { name: 'Preview supplied statement closing control' }).click();
    await m.getByRole('checkbox', { name: /I reviewed this exact schedule/ }).check();
    await m.getByRole('button', { name: 'Record this source schedule' }).click();
    await expect.poll(() => originals.get('PREPARE_STATEMENT')).toMatch(fixtureGuid);
    await expect(m.locator('[data-schedule-id="'+originals.get('PREPARE_STATEMENT')+'"]')).toContainText(/Supplied statement.*DRAFT/);
    const r = await reviewer.newPage(); await r.goto(href);
    for (const id of originals.values()) {
      const row = r.locator('[data-schedule-id="' + id + '"]');
      await row.getByLabel('Independent approval conclusion').fill('Synthetic independently reviewed closing control');
      await row.getByRole('button', { name: 'Preview independent schedule approval' }).click();
      await r.getByRole('checkbox', { name: /I reviewed this exact schedule/ }).check();
      await r.getByRole('button', { name: 'Approve this source schedule' }).click();
      await expect(row).toContainText('APPROVED');
    }
    expect([...originals.values()].length).toBe(2);
    expect(new Set(originals.values()).size).toBe(2);
    expect(approvals.sort()).toEqual([...originals.values()].sort());
    expect(recovered && authors.size === 1 && reviewers.size === 1).toBe(true);
    expect([...authors][0]).not.toBe([...reviewers][0]);
    expect(posts).toBe(8);
  } finally { await Promise.all([maker.close(), reviewer.close()]); }
});
