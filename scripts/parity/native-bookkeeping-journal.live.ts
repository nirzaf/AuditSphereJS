import { expect, test } from '@playwright/test';
import { resolve, sep } from 'node:path';

test('Set up the first native draft period and record one standard draft without posting', async ({ browser }) => {
  const env = (key: string) => process.env['NATIVE_BOOKKEEPING_JOURNAL_' + key];
  const origin = env('ORIGIN'), client = env('CLIENT_ID'), clientName = env('CLIENT_NAME');
  const nativeProfileId = env('PROFILE_ID'), acceptanceDecisionId = env('DECISION_ID');
  const debitCode = env('DEBIT_ACCOUNT_CODE'), creditCode = env('CREDIT_ACCOUNT_CODE');
  const cookie = env('STAFF_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  const review = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_REVIEW_BROWSER'] === '1';
  const reviewerCookie = env('REVIEWER_COOKIE')?.match(/^auditsphere_session=([^;\s=]+)$/)?.[1];
  if (review && (!reviewerCookie || reviewerCookie === cookie)) throw new Error('An independent synthetic reviewer session is required.');
  const rework = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_REWORK_BROWSER'] === '1';
  if (rework && !review) throw new Error('The rework fixture requires the real review workflow first.');
  const posting = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_POST_BROWSER'] === '1';
  if (posting && !rework) throw new Error('The posting fixture requires the real rework workflow first.');
  const reversal = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_REVERSAL_BROWSER'] === '1';
  if (reversal && !posting) throw new Error('The reversal fixture requires the actual posting workflow.');
  const postReversal = process.env['RUN_NATIVE_BOOKKEEPING_JOURNAL_POST_REVERSAL_BROWSER'] === '1';
  if (postReversal && !reversal) throw new Error('The posted reversal fixture requires creating a genuine reversal draft first.');
  let reversalId: string | undefined;
  const reversalNumber = 'BROWSER-NATIVE-REV-001', reversalReason = 'Browser verified full reversal';
  const reversalDate = '2026-07-01', reversalEvidence = 'Synthetic source correction evidence';
  const postReason = 'Native browser fixture independently approved this exact reviewed draft';
  let submitRevision = '1';
  const reworkedDescription = 'Browser reworked standard native draft';
  const replacementAmount = '22.345678';
  const reason = 'Browser independent return';
  const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) || !clientName || !client || !guid.test(client) ||
      !nativeProfileId || !guid.test(nativeProfileId) || !acceptanceDecisionId || !guid.test(acceptanceDecisionId) ||
      !debitCode || !creditCode || debitCode === creditCode || !cookie) throw new Error('Isolated native journal draft fixture required.');
  const endpoint = origin + '/api/ui/accounting/clients/' + client;
  const build = resolve('dist/ui/browser');
  const writes: string[] = [];
  const periodBody = { code: 'NATIVE-2026', start: '2026-01-01', end: '2026-12-31', basis: 'STATUTORY',
    currency: 'QAR', priorPeriodId: null, reviewed: true, nativeProfileId, acceptanceDecisionId };
  const lines = [{ accountCode: debitCode, description: '', debit: '12.345678', credit: '0' },
    { accountCode: creditCode, description: '', debit: '0', credit: '12.345678' }];
  const description = 'Browser standard native draft', journalNumber = 'BROWSER-NATIVE-001', postingDate = '2026-06-30';
  let periodId: string | undefined;
  let journalId: string | undefined;
  let verifiedDetail = false;
  let digest: string | undefined;
  const context = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
  try {
    await context.addCookies([{ name: 'auditsphere_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== 'GET') {
        writes.push(request.method() + ':' + request.url());
        if (request.method() !== 'POST') return route.abort();
        if (!periodId && request.url() === endpoint + '/periods') expect(request.postDataJSON()).toEqual(periodBody);
        else if (periodId && !journalId && request.url() === endpoint + '/operational-journals')
          expect(request.postDataJSON()).toEqual({ periodId, journalNumber, description, postingDate, reviewed: true, acceptanceDecisionId, lines });
        else if (review && (journalId || reversalId) && [journalId, reversalId].filter(Boolean).some(id => request.url() === endpoint + '/operational-journals/' + id + '/submit'))
          expect(request.postDataJSON()).toEqual({ revision: submitRevision, previewDigest: digest, reviewed: true });
        else if (rework && journalId && request.url() === endpoint + '/operational-journals/' + journalId + '/rework')
          expect(request.postDataJSON()).toEqual({ revision: '3', description: reworkedDescription, postingDate, reviewed: true,
            lines: lines.map(line => ({ ...line, debit: line.debit === '0' ? '0' : replacementAmount,
              credit: line.credit === '0' ? '0' : replacementAmount })).map(line => ({
                ...line, debit: line.debit === '0' ? expect.stringMatching(/^0(?:\.0{1,6})?$/) : line.debit,
                credit: line.credit === '0' ? expect.stringMatching(/^0(?:\.0{1,6})?$/) : line.credit,
              })) });
        else if (reversal && journalId && request.url() === endpoint + '/operational-journals/' + journalId + '/reversal')
          expect(request.postDataJSON()).toEqual({ revision: '6', periodId, postingDate: reversalDate, journalNumber: reversalNumber,
            reason: reversalReason, evidenceReference: reversalEvidence, reviewed: true });
        else return route.abort();
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const result = await response.json();
        if (reversal && request.url().endsWith('/reversal')) {
          expect(result.id).toMatch(guid);
          expect(result.id).not.toBe(journalId);
          reversalId = result.id;
          return route.fulfill({ response });
        }
        if (rework && request.url().endsWith('/rework')) {
          expect(result).toEqual({ id: journalId });
          return route.fulfill({ response });
        }
        if (review && request.url().endsWith('/submit')) {
          expect(result).toEqual({ accepted: true });
          return route.fulfill({ response });
        }
        expect(typeof result.id === 'string' && guid.test(result.id)).toBe(true);
        if (!periodId) periodId = result.id;
        else journalId = result.id;
        return route.fulfill({ response });
      }
      const previewId = [journalId, reversalId].find(id => !!id && request.url() === endpoint + '/operational-journals/' + id + '/preview');
      if (review && previewId) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        const body = await response.json();
        expect(body).toMatchObject({ journalId: previewId, clientId: client, periodId, revision: submitRevision, status: 'DRAFT' });
        expect(body.digest).toMatch(/^[0-9a-f]{64}$/);
        digest = body.digest;
        return route.fulfill({ response });
      }
      if (!verifiedDetail && journalId && request.url() === endpoint + '/operational-journals/' + journalId) {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ id: journalId, clientId: client, periodId, status: 'DRAFT', revision: '1',
          journalNumber, description, decisions: [], nativeDraftOnly: !review, canDraft: true });
        verifiedDetail = true;
        return route.fulfill({ response });
      }
      if (!url.pathname.startsWith('/ui/')) return route.continue();
      const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
      return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin + '/ui/app/accounting');
    const search = page.getByRole('textbox', { name: 'Search client name' });
    await search.fill(clientName);
    await search.press('Enter');
    await page.getByRole('button', { name: clientName, exact: true }).click();
    const period = page.getByRole('region', { name: 'Initial native reporting period' });
    await period.getByLabel('Native period code').fill(periodBody.code);
    await period.getByLabel('Native period start').fill(periodBody.start);
    await period.getByLabel('Native period end').fill(periodBody.end);
    await period.getByLabel('Native period reporting basis').fill(periodBody.basis);
    await period.getByRole('checkbox', { name: /I reviewed the client, dates and profile currency/ }).check();
    await period.getByRole('button', { name: 'Create first native period' }).click();
    await expect(period.getByText(/NATIVE-2026 .* DRAFT .* revision 1/)).toBeVisible();
    await expect(period.getByRole('button', { name: 'Create first native period' })).toHaveCount(0);

    const drafts = page.getByRole('region', { name: 'Native standard journal drafts' });
    const periodPick = drafts.getByRole('combobox', { name: 'Native journal period' });
    await expect(periodPick).toHaveValue('');
    await periodPick.selectOption({ label: 'NATIVE-2026 · QAR' });
    await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
    await drafts.getByLabel('Journal number').fill(journalNumber);
    await drafts.getByLabel('Journal description').fill(description);
    await drafts.getByLabel('Journal accounting date').fill(postingDate);
    for (let index = 0; index < lines.length; index++) {
      const line = drafts.getByRole('table', { name: 'Enter balanced journal lines' }).getByRole('row').nth(index + 1);
      await line.getByRole('textbox', { name: 'Journal account code' }).fill(lines[index].accountCode);
      await line.getByRole('textbox', { name: 'Debit' }).fill(lines[index].debit);
      await line.getByRole('textbox', { name: 'Credit' }).fill(lines[index].credit);
    }
    const save = drafts.getByRole('button', { name: 'Save standard journal draft' });
    await expect(save).toBeDisabled();
    await drafts.getByRole('checkbox', { name: /I reviewed this client, date/ }).check();
    await save.click();
    await expect(drafts.getByRole('heading', { name: 'Saved draft ' + journalNumber })).toBeVisible();
    await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
    await expect(drafts.getByRole('row').filter({ hasText: journalNumber })).toContainText('DRAFT · revision 1');
    await expect(drafts.getByRole('button', { name: /post|approve/i })).toHaveCount(0);
    expect(verifiedDetail).toBe(true);
    const expected = ['POST:' + endpoint + '/periods', 'POST:' + endpoint + '/operational-journals'];
    if (review && reviewerCookie && journalId) {
      const journal = endpoint + '/operational-journals/' + journalId;
      await drafts.getByRole('button', { name: 'Preview standard journal' }).click();
      const submission = drafts.getByRole('region', { name: 'Standard journal submission review' });
      await expect(submission).toContainText('revision 1');
      await submission.getByRole('checkbox').check();
      await submission.getByRole('button', { name: 'Submit standard journal for review' }).click();
      await expect(drafts.getByText(/SUBMITTED · revision 2/)).toBeVisible();
      await expect(drafts.getByRole('button', { name: 'Return standard journal' })).toHaveCount(0);
      const independent = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
      try {
        await independent.addCookies([{ name: 'auditsphere_session', value: reviewerCookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
        await independent.route('**/*', async route => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          if (request.method() !== 'GET') {
            writes.push('reviewer:' + request.method() + ':' + request.url());
            if (request.method() !== 'POST' || request.url() !== journal + '/return') return route.abort();
            expect(request.postDataJSON()).toEqual({ revision: '2', reason, reviewed: true });
            const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
            expect(response.ok()).toBe(true);
            expect(await response.json()).toEqual({ returned: true });
            return route.fulfill({ response });
          }
          if (!url.pathname.startsWith('/ui/')) return route.continue();
          const file = resolve(build, request.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
          return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
        });
        const reviewPage = await independent.newPage();
        await reviewPage.goto(origin + '/ui/app/accounting');
        const reviewSearch = reviewPage.getByRole('textbox', { name: 'Search client name' });
        await reviewSearch.fill(clientName);
        await reviewSearch.press('Enter');
        await reviewPage.getByRole('button', { name: clientName, exact: true }).click();
        const reviewDrafts = reviewPage.getByRole('region', { name: 'Native standard journal drafts' });
        await reviewDrafts.getByRole('combobox', { name: 'Native journal period' }).selectOption({ label: 'NATIVE-2026 · QAR' });
        await reviewDrafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
        await reviewDrafts.getByRole('button', { name: journalNumber, exact: true }).click();
        const returnView = reviewDrafts.getByRole('region', { name: 'Independent return review' });
        await returnView.getByLabel('Journal return reason').fill(reason);
        await returnView.getByRole('checkbox').check();
        await returnView.getByRole('button', { name: 'Return standard journal' }).click();
        await expect(reviewDrafts.getByText(/RETURNED · revision 3/)).toBeVisible();
      } finally { await independent.close(); }
      await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
      await drafts.getByRole('button', { name: journalNumber, exact: true }).click();
      await expect(drafts.getByText('Return reason: ' + reason)).toBeVisible();
      await drafts.getByRole('button', { name: 'Show retained submission snapshots' }).click();
      const frozen = drafts.getByRole('region', { name: 'Retained submission snapshot' });
      await expect(frozen.getByRole('heading', { name: 'Submitted revision 2' })).toBeVisible();
      await expect(frozen.getByRole('row').filter({ hasText: debitCode })).toContainText('12.345678');
      expected.push('POST:' + journal + '/submit', 'reviewer:POST:' + journal + '/return');
      if (rework) {
        await drafts.getByRole('button', { name: 'Rework returned native journal' }).click();
        const edit = drafts.getByRole('group', { name: 'Rework returned native draft' });
        await expect(edit.getByRole('textbox', { name: 'Journal description' })).toHaveValue(description);
        await expect(edit.getByRole('textbox', { name: 'Journal number' })).toHaveCount(0);
        await edit.getByRole('textbox', { name: 'Journal description' }).fill(reworkedDescription);
        const exactLines = edit.getByRole('table', { name: 'Enter balanced journal lines' });
        const debit = exactLines.getByRole('textbox', { name: 'Debit' }).first();
        const credit = exactLines.getByRole('textbox', { name: 'Credit' }).nth(1);
        await expect(debit).toHaveValue('12.345678');
        await expect(credit).toHaveValue('12.345678');
        await debit.fill(replacementAmount);
        await credit.fill(replacementAmount);
        const saveRework = edit.getByRole('button', { name: 'Save reworked native draft' });
        await expect(saveRework).toBeDisabled();
        await edit.getByRole('checkbox', { name: /I reviewed this client, date/ }).check();
        await saveRework.click();
        await expect(drafts.getByText(reworkedDescription + ' · QAR · DRAFT · revision 4')).toBeVisible();
        await expect(drafts.getByRole('table', { name: 'Saved balanced draft lines' })).toContainText(replacementAmount);
        await drafts.getByRole('button', { name: 'Show retained submission snapshots' }).click();
        await expect(frozen.getByRole('heading', { name: 'Submitted revision 2' })).toBeVisible();
        await expect(frozen).toContainText('12.345678');
        await expect(frozen).not.toContainText(replacementAmount);
        expected.push('POST:' + journal + '/rework');
        if (posting) {
          submitRevision = '4';
          await drafts.getByRole('button', { name: 'Preview standard journal' }).click();
          const exact = drafts.getByRole('region', { name: 'Standard journal submission review' });
          await expect(exact).toContainText('revision 4');
          await exact.getByRole('checkbox').check();
          await exact.getByRole('button', { name: 'Submit standard journal for review' }).click();
          await expect(drafts.getByText(/SUBMITTED · revision 5/)).toBeVisible();
          expected.push('POST:' + journal + '/submit');
          const poster = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
          try {
            let reviewerDigest: string | undefined;
            let commandId: string | undefined;
            let confirmed = false;
            let ledgerRead = false;
            await poster.addCookies([{ name: 'auditsphere_session', value: reviewerCookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
            await poster.route('**/*', async route => {
              const req = route.request(), url = new URL(req.url());
              if (url.origin !== origin) return route.abort();
              if (req.method() !== 'GET') {
                writes.push('poster:' + req.method() + ':' + req.url());
                if (req.method() !== 'POST' || req.url() !== journal + '/post' || commandId) return route.abort();
                const body = req.postDataJSON();
                expect(body).toEqual({ revision: '5', previewDigest: reviewerDigest, reason: postReason, reviewed: true, commandId: expect.stringMatching(guid) });
                commandId = body.commandId;
                const ack = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                expect(ack.ok()).toBe(true);
                expect(await ack.json()).toMatchObject({ commandId, journalId, submittedRevision: '5', postedRevision: '6', status: 'POSTED' });
                return route.abort();
              }
              if (req.url() === journal + '/preview') {
                const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                expect(result.ok()).toBe(true);
                const body = await result.json();
                expect(body).toMatchObject({ journalId, clientId: client, periodId, revision: '5', status: 'SUBMITTED' });
                expect(body.digest).toMatch(/^[0-9a-f]{64}$/);
                reviewerDigest = body.digest;
                return route.fulfill({ response: result });
              }
              if (commandId && req.url() === endpoint + '/operational-posting-receipts/' + commandId) {
                const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                expect(result.ok()).toBe(true);
                expect(await result.json()).toMatchObject({ commandId, journalId, submittedRevision: '5', postedRevision: '6',
                  previewDigest: reviewerDigest, status: 'POSTED' });
                confirmed = true;
                return route.fulfill({ response: result });
              }
              if (url.pathname.endsWith('/operational-ledger')) {
                expect(confirmed).toBe(true);
                const result = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                expect(result.ok()).toBe(true);
                const body = await result.json();
                expect(body).toMatchObject({ nativeManualLedger: true, periodId, page: 0 });
                expect(body.entries.filter((row: { journalId: string }) => row.journalId === journalId)).toEqual([
                  expect.objectContaining({ accountCode: debitCode, debit: replacementAmount, credit: expect.stringMatching(/^0(?:\.0{1,6})?$/) }),
                  expect.objectContaining({ accountCode: creditCode, credit: replacementAmount, debit: expect.stringMatching(/^0(?:\.0{1,6})?$/) }),
                ]);
                ledgerRead = true;
                return route.fulfill({ response: result });
              }
              if (!url.pathname.startsWith('/ui/')) return route.continue();
              const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
              return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
            });
            const posterPage = await poster.newPage();
            await posterPage.goto(origin + '/ui/app/accounting');
            const posterSearch = posterPage.getByRole('textbox', { name: 'Search client name' });
            await posterSearch.fill(clientName);
            await posterSearch.press('Enter');
            await posterPage.getByRole('button', { name: clientName, exact: true }).click();
            const postingView = posterPage.getByRole('region', { name: 'Native standard journal drafts' });
            await postingView.getByRole('combobox', { name: 'Native journal period' }).selectOption({ label: 'NATIVE-2026 · QAR' });
            await postingView.getByRole('button', { name: 'Refresh native journal drafts' }).click();
            await postingView.getByRole('button', { name: journalNumber, exact: true }).click();
            await postingView.getByRole('button', { name: 'Preview native journal for posting' }).click();
            const reviewView = postingView.getByRole('region', { name: 'Independent native posting review' });
            await reviewView.getByLabel('Native posting reason').fill(postReason);
            await reviewView.getByRole('checkbox').check();
            await reviewView.getByRole('button', { name: 'Approve and post native journal' }).click();
            await expect(postingView.getByText(/Posting outcome unconfirmed/)).toBeVisible();
            await expect(postingView.getByRole('button', { name: /retry.*post/i })).toHaveCount(0);
            await postingView.getByRole('button', { name: 'Recover posting receipt' }).click();
            await expect(postingView.getByText(/Confirmed native journal posting.*posted revision 6/)).toBeVisible();
            await postingView.getByRole('button', { name: 'Show native manual posted ledger' }).click();
            const ledger = postingView.getByRole('region', { name: 'Native manual ledger journal movements' });
            await expect(ledger.getByRole('row').filter({ hasText: debitCode })).toContainText('+' + replacementAmount);
            await expect(ledger.getByRole('row').filter({ hasText: creditCode })).toContainText('-' + replacementAmount);
            expect(confirmed && ledgerRead).toBe(true);
            expected.push('poster:POST:' + journal + '/post');
          } finally { await poster.close(); }
          if (reversal) {
            await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
            await drafts.getByRole('button', { name: journalNumber, exact: true }).click();
            const reversalForm = drafts.getByRole('region', { name: 'Prepare full native reversal' });
            await expect(reversalForm).toContainText('revision 6');
            await reversalForm.getByRole('button', { name: 'Check original posted movements' }).click();
            await reversalForm.getByLabel('Reversal journal number').fill(reversalNumber);
            await reversalForm.getByLabel('Reversal posting date').fill(reversalDate);
            await reversalForm.getByLabel('Reversal reason').fill(reversalReason);
            await reversalForm.getByLabel('Reversal evidence reference').fill(reversalEvidence);
            await reversalForm.getByRole('checkbox').check();
            await reversalForm.getByRole('button', { name: 'Create full reversal draft' }).click();
            await expect(drafts.getByRole('heading', { name: 'Saved draft ' + reversalNumber })).toBeVisible();
            const opposite = drafts.getByRole('table', { name: 'Saved balanced draft lines' });
            await expect(opposite.getByRole('row').filter({ hasText: debitCode }).getByRole('cell').nth(3)).toHaveText(replacementAmount);
            await expect(opposite.getByRole('row').filter({ hasText: creditCode }).getByRole('cell').nth(2)).toHaveText(replacementAmount);
            await expect(drafts.getByRole('button', { name: 'Edit native journal draft' })).toHaveCount(0);
            await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
            await drafts.getByRole('button', { name: journalNumber, exact: true }).click();
            await expect(drafts.getByText(/POSTED · revision 6/)).toBeVisible();
            await expect(drafts.getByText(/Linked reversal .* DRAFT.*original remains posted/)).toBeVisible();
            expected.push('POST:' + journal + '/reversal');
            if (postReversal && reversalId) {
              const oppositeEndpoint = endpoint + '/operational-journals/' + reversalId;
              submitRevision = '1';
              await drafts.getByRole('button', { name: 'Refresh native journal drafts' }).click();
              await drafts.getByRole('button', { name: reversalNumber, exact: true }).click();
              await drafts.getByRole('button', { name: 'Preview standard journal' }).click();
              const consent = drafts.getByRole('region', { name: 'Standard journal submission review' });
              await consent.getByRole('checkbox').check();
              await consent.getByRole('button', { name: 'Submit standard journal for review' }).click();
              await expect(drafts.getByText(/SUBMITTED · revision 2/)).toBeVisible();
              expected.push('POST:' + oppositeEndpoint + '/submit');
              const independent = await browser.newContext({ locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' });
              let previewDigest: string | undefined;
              let sawOffset = false;
              try {
                await independent.addCookies([{ name: 'auditsphere_session', value: reviewerCookie, url: origin, httpOnly: true, sameSite: 'Lax' }]);
                await independent.route('**/*', async route => {
                  const req = route.request(), url = new URL(req.url());
                  if (url.origin !== origin) return route.abort();
                  if (req.method() !== 'GET') {
                    writes.push('reversal-poster:' + req.method() + ':' + req.url());
                    if (req.method() !== 'POST' || req.url() !== oppositeEndpoint + '/post') return route.abort();
                    const body = req.postDataJSON();
                    expect(body).toEqual({ revision: '2', previewDigest, reason: 'Independent full reversal review', reviewed: true, commandId: expect.stringMatching(guid) });
                    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                    expect(response.ok()).toBe(true);
                    expect(await response.json()).toMatchObject({ journalId: reversalId, submittedRevision: '2', postedRevision: '3', status: 'POSTED' });
                    return route.fulfill({ response });
                  }
                  if (req.url() === oppositeEndpoint + '/preview') {
                    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                    expect(response.ok()).toBe(true);
                    const body = await response.json();
                    expect(body).toMatchObject({ journalId: reversalId, clientId: client, periodId, status: 'SUBMITTED', revision: '2' });
                    expect(body.digest).toMatch(/^[0-9a-f]{64}$/);
                    previewDigest = body.digest;
                    return route.fulfill({ response });
                  }
                  if (url.pathname.endsWith('/operational-ledger')) {
                    const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
                    expect(response.ok()).toBe(true);
                    const ledger = await response.json();
                    const originalRows = ledger.entries.filter((row: { journalId: string }) => row.journalId === journalId);
                    const oppositeRows = ledger.entries.filter((row: { journalId: string }) => row.journalId === reversalId);
                    expect(originalRows).toHaveLength(2);
                    expect(oppositeRows).toHaveLength(2);
                    for (const original of originalRows) {
                      expect(original).toMatchObject({ reversedByJournalId: reversalId, reversedByStatus: 'POSTED' });
                      expect(oppositeRows.find((row: { accountCode: string }) => row.accountCode === original.accountCode))
                        .toMatchObject({ reversesJournalId: journalId, debit: original.credit, credit: original.debit });
                    }
                    sawOffset = true;
                    return route.fulfill({ response });
                  }
                  if (!url.pathname.startsWith('/ui/')) return route.continue();
                  const file = resolve(build, req.isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
                  return file.startsWith(build + sep) ? route.fulfill({ path: file }) : route.abort();
                });
                const independentPage = await independent.newPage();
                await independentPage.goto(origin + '/ui/app/accounting');
                const searchAgain = independentPage.getByRole('textbox', { name: 'Search client name' });
                await searchAgain.fill(clientName);
                await searchAgain.press('Enter');
                await independentPage.getByRole('button', { name: clientName, exact: true }).click();
                const exact = independentPage.getByRole('region', { name: 'Native standard journal drafts' });
                await exact.getByRole('combobox', { name: 'Native journal period' }).selectOption({ label: 'NATIVE-2026 · QAR' });
                await exact.getByRole('button', { name: 'Refresh native journal drafts' }).click();
                await exact.getByRole('button', { name: reversalNumber, exact: true }).click();
                await exact.getByRole('button', { name: 'Preview native journal for posting' }).click();
                const independentConsent = exact.getByRole('region', { name: 'Independent native posting review' });
                await independentConsent.getByLabel('Native posting reason').fill('Independent full reversal review');
                await independentConsent.getByRole('checkbox').check();
                await independentConsent.getByRole('button', { name: 'Approve and post native journal' }).click();
                await expect(exact.getByText(/Confirmed native journal posting.*posted revision 3/)).toBeVisible();
                await exact.getByRole('button', { name: 'Show native manual posted ledger' }).click();
                const ledgerRows = exact.getByRole('region', { name: 'Native manual ledger journal movements' });
                await expect(ledgerRows.getByRole('row').filter({ hasText: debitCode })).toContainText('-' + replacementAmount);
                await expect(ledgerRows.getByRole('row').filter({ hasText: creditCode })).toContainText('+' + replacementAmount);
                expect(sawOffset).toBe(true);
                expected.push('reversal-poster:POST:' + oppositeEndpoint + '/post');
              } finally { await independent.close(); }
            }
          }
        }
      }
    }
    expect(writes).toEqual(expected);
  } finally { await context.close(); }
});
