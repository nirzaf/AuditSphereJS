import { test, expect } from '@playwright/test';
import { resolve, sep } from 'node:path';

const clientId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const actor = { staff: true, firmId: clientId, userId: clientId, generation: '1', displayName: 'Review Partner' };
const question = {
  code: 'CE-001', section: 'A.1', prompt: "Has the client's legal existence been verified?", category: 'Identity',
  answerType: 'BOOLEAN', templateVersion: '1.1', requiresEvidence: true, escalatesOnChange: false,
  adverse: false, answer: null, evidence: null, revision: '0', priorAnswer: null, priorEvidence: null,
  answeredBy: null, answerState: 'UNANSWERED', applicabilityReason: null, questionRequirement: 'REQUIRED',
  attachmentRequirement: 'REQUIRED', answerRiskTreatment: 'MANDATORY_FAVORABLE_RED', evidenceRevision: '0', attachment: null,
};
const assessment = {
  targetEngagement: null, targetOpportunity: null, selectedDecision: null, historical: false, repository: null,
  client: { id: clientId, legalName: 'Gulf Trading WLL', registrationNumber: null, status: 'PROSPECT' },
  answered: 0, total: 1, totalReviews: 0, clearedReviews: 0, specialistTimeline: [],
  sections: [{ section: 'A.1', answered: 0, total: 1 }],
  checklist: { clientId, generation: '1', path: 'NEW_CLIENT', currentDecision: null, priorDecision: null,
    ready: false, canEdit: true, canReview: false, canDecide: false, canStartContinuance: false,
    questions: [question], clearances: [], blockers: [{ kind: 'evidence-missing', questionCode: 'CE-001',
      message: 'CE-001 needs its required supporting document before progression.' }] },
};

const lead = {
  id: clientId, name: 'Gulf Trading WLL', status: 'QUALIFIED', source: 'Referral', ownerUserId: null,
  ownerName: 'Not assigned', createdAt: '2026-10-18T09:00:00Z', opportunities: [], opportunitiesHasMore: false,
  history: [], historyHasMore: false, hasLegacyHistoryGap: false, unlistedServiceRequests: [], canReviewUnlistedServices: false,
  serviceRoutes: [{ id: 'EL-STATUTORY-AUDIT-ISA210-v1', serviceRoute: 'FinancialStatementAudit',
    heading: 'Statutory audit engagement — ISA 210', entityScopeTemplate: 'Audit of the standalone financial statements of {clientName}.' }],
};
for (const screen of ['discovery', 'evidence']) for (const width of [390, 1440]) test(`${screen} at ${width}px`, async ({ browser }, info) => {
  const reference = process.env['AUDITSPHERE_REFERENCE_BUILD'];
  if (!reference) throw new Error('Set AUDITSPHERE_REFERENCE_BUILD to the independent source browser build.');
  const images: Buffer[] = [];
  for (const [name, root] of [['source', resolve(reference)], ['target', resolve('dist/ui/browser')]] as const) {
    const page = await browser.newPage({ locale: 'en-US', timezoneId: 'UTC', reducedMotion: 'reduce', viewport: { width, height: 900 } });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://localhost') return route.abort();
      const path = url.pathname;
      if (path === `/api/ui/leads/${clientId}`) return route.fulfill({ json: lead });
      if (path === '/api/ui/session') return route.fulfill({ json: actor });
      if (path === `/api/ui/clients/${clientId}/assessment`) return route.fulfill({ json: assessment });
      if (!path.startsWith('/ui/')) return route.fulfill({ status: 404 });
      const file = resolve(root, route.request().isNavigationRequest() ? 'index.html' : path.slice(4));
      if (!file.startsWith(root + sep)) return route.abort();
      return route.fulfill({ path: file });
    });
    if (screen === 'discovery') {
      await page.goto(`http://localhost/ui/app/practice/leads/${clientId}`);
      await page.getByText('Record discovery opportunity', { exact: true }).click();
      await expect(page.locator('[name=jurisdiction]')).toHaveValue('Qatar');
      await page.locator('[name=prospectiveLegalName]').fill(lead.name);
      await page.locator('[name=jurisdiction]').fill('Oman');
      await expect(page.locator('[name=registration]')).toHaveValue('');
    } else {
      await page.goto(`http://localhost/ui/app/clients/${clientId}/assessment`);
      await expect(page.locator('#CE-001-attachment')).toBeVisible();
      await page.locator('#CE-001-defer-reason').fill('Awaiting registration document');
    }
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const path = info.outputPath(name + '.png');
    images.push(await page.screenshot({ path, fullPage: true, animations: 'disabled', caret: 'hide' }));
    await page.close();
  }
  expect(images[0].equals(images[1])).toBe(true);
});
