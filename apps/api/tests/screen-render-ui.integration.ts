import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { approveNativePlanningBasisFixture } from './native-planning-basis-fixture.js';
import { prerequisiteEvidence, questionUpload } from './question-evidence-fixture.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

/**
 * The routes the parity matrix listed without rendered-workflow evidence that open without a record id. `redirect`
 * is the source's own redirect (AuditSphereOps.Ui app.routes.ts). `pending` names what the fixture does not seed
 * yet: those routes are opened and reported but do not fail the test, and they stay unverified in the register.
 * `gate` is the one source gate message a page shows by design for this fixture; any other error state still fails.
 */
type ScreenRoute = { path: string; as: Role; redirect?: string; pending?: string; gate?: string; url?: string; label?: string };
const routes: readonly ScreenRoute[] = [
  { path: 'app/administration', as: 'admin' },
  { path: 'app/administration/users', as: 'admin' },
  { path: 'app/administration/oversight-access', as: 'admin' },
  { path: 'app/administration/microsoft365', as: 'admin', redirect: 'app/administration/microsoft365/tenant-connection' },
  { path: 'app/administration/microsoft365/tenant-connection', as: 'admin' }, { path: 'app/operations', as: 'admin' },
  { path: 'app/profile', as: 'partner' }, { path: 'app/work', as: 'partner' }, { path: 'app/overview', as: 'partner', redirect: 'app', pending: 'the portfolio shows the source gate: progress needs task and lifecycle evidence for the planning engagement' },
  { path: 'app/audit/library', as: 'partner' },
  { path: 'app/library', as: 'partner' },
  { path: 'app/finance', as: 'finance' }, { path: 'app/finance/books', as: 'finance' },
  { path: 'app/finance/fee-agreements', as: 'finance' }, { path: 'app/finance/invoices', as: 'finance' },
  { path: 'app/finance/receivables-aging', as: 'finance' }, { path: 'app/finance/end-of-service', as: 'partner' },
  { path: 'app/accounting/evidence', as: 'partner' },
  { path: 'app/accounting/rollforward', as: 'partner' },
  { path: 'app/accounting/restatements', as: 'partner' },
  { path: 'app/accounting/reviews', as: 'partner' }, { path: 'app/accounting/differences', as: 'partner' },
  { path: 'app/practice/time', as: 'partner' }, { path: 'app/practice/workflow-templates', as: 'partner' },
  { path: 'app/practice/reminder-rules', as: 'partner' }, { path: 'app/practice/rate-cards', as: 'partner' },
  { path: 'app/practice/resources', as: 'partner' }, { path: 'app/practice/analytics', as: 'partner' },
  { path: 'app/practice/commercial-settings', as: 'partner' }, { path: 'app/practice/pipeline', as: 'partner' },
  { path: 'app/practice/leads', as: 'partner' },
  { path: 'app/quality-reviews', as: 'quality' },
];

/** Matrix routes that open a record, filled with the fixture's own ids. */
const recordPending: Record<string, string> = {
  statements: 'shows the source gate: no approved mapping in a reporting context',
  accounting: 'shows the source gate: the client has no accounting profile',
};
type RecordIds = { clientId: string; engagementId: string; proposalId: string; prospectId: string; decisionId: string; libraryEntryId: string; agreementId: string; invoiceId: string; findingId: string; populationId: string; reconciliationId: string; activatedEngagementId: string; nativeClientId: string; nativeDatasetId: string; nativeImportBatchId: string; reviewPointId: string; periodId: string; datasetId: string; accountsId: string };
const recordRoutes = (ids: RecordIds): ScreenRoute[] => [
  // The source resolves an assessment link to its client's acceptance workspace (AssessmentRoute).
  { path: 'app/assessments/:id', url: `app/assessments/${ids.prospectId}`, redirect: `app/clients/${ids.prospectId}/assessment`, as: 'partner' },
  { path: 'app/assessments/:id/decision', url: `app/assessments/${ids.decisionId}/decision`, redirect: `app/clients/${ids.prospectId}/assessment`, as: 'partner' },
  { path: 'app/library/:id', url: `app/library/${ids.libraryEntryId}`, as: 'partner' },
  { path: 'app/finance/fee-agreements/:id', url: `app/finance/fee-agreements/${ids.agreementId}`, as: 'finance' },
  { path: 'app/practice/invoices/:id', url: `app/practice/invoices/${ids.invoiceId}`, as: 'finance' },
  { path: 'app/findings/:id', url: `app/findings/${ids.findingId}`, as: 'partner' },
  { path: 'app/audit/populations/:id', url: `app/audit/populations/${ids.populationId}`, as: 'partner' },
  { path: 'app/reviews/:id', url: `app/reviews/${ids.reviewPointId}`, as: 'partner' },
  { path: 'app/accounting/reconciliations/:id', url: `app/accounting/reconciliations/${ids.reconciliationId}`, as: 'partner' },
  // Valuation preparation and the evidence record open on the retained reconciliation; its blockers show as the source's guidance.
  ...(['ECL', 'INVENTORY'] as const).map(kind => ({ path: 'app/accounting/reconciliations/:id/prepare/:kind',
    url: `app/accounting/reconciliations/${ids.reconciliationId}/prepare/${kind}`, label: kind, as: 'partner' as const })),
  { path: 'app/accounting/evidence/:kind/:id', url: `app/accounting/evidence/RECONCILIATION/${ids.reconciliationId}`, as: 'partner' },
  { path: 'app/accounting/evidence/:kind/:id/actions', url: `app/accounting/evidence/RECONCILIATION/${ids.reconciliationId}/actions`, as: 'partner' },
  { path: 'app/accounting/periods/:id', url: `app/accounting/periods/${ids.periodId}`, as: 'partner' },
  { path: 'app/accounting/clients/:clientId/native-sources/:datasetId', url: `app/accounting/clients/${ids.nativeClientId}/native-sources/${ids.nativeDatasetId}`, as: 'partner' },
  { path: 'app/accounting/clients/:clientId/native-sources/:datasetId/general-ledger', url: `app/accounting/clients/${ids.nativeClientId}/native-sources/${ids.nativeDatasetId}/general-ledger`, as: 'partner' },
  { path: 'app/accounting/clients/:clientId/native-gl-sources/:importBatchId', url: `app/accounting/clients/${ids.nativeClientId}/native-gl-sources/${ids.nativeImportBatchId}`, as: 'partner' },
  ...['archive', 'pbc', 'completion', 'confirmations', 'audit-fieldwork', 'audit-plan', 'statements', 'reconciliation/new', 'specialists/new']
    // The confirmation register and PBC requests open on the activated native audit; the other tails on the planning engagement.
    .map(tail => ({ path: `app/engagements/:id/${tail}`, url: `app/engagements/${['pbc', 'confirmations'].includes(tail) ? ids.activatedEngagementId : ids.engagementId}/${tail}`, as: 'partner' as const,
      ...(recordPending[tail] ? { pending: recordPending[tail] } : {}) })),
  { path: 'app/practice/proposals/:id', url: `app/practice/proposals/${ids.proposalId}`, as: 'partner' },
  { path: 'app/practice/proposals/:id/client-conversion', url: `app/practice/proposals/${ids.proposalId}/client-conversion`, as: 'partner' },
  { path: 'app/engagements/:id', url: `app/engagements/${ids.engagementId}`, as: 'partner', gate: 'Progress requires supported task and lifecycle evidence. No percentage is available.' },
  { path: 'app/completion/:id', url: `app/completion/${ids.engagementId}`, as: 'partner' },
  { path: 'app/audit/plans/:id', url: `app/audit/plans/${ids.engagementId}`, as: 'partner' },
  { path: 'app/clients/:id/engagements/new', url: `app/clients/${ids.clientId}/engagements/new`, as: 'partner' },
  { path: 'app/clients/:id/contacts/new', url: `app/clients/${ids.clientId}/contacts/new`, as: 'partner' },
  { path: 'app/accounting/clients/:clientId/operational-opening-balances', url: `app/accounting/clients/${ids.nativeClientId}/operational-opening-balances`, as: 'partner' },
  { path: 'app/accounting/clients/:clientId/native-sources/new', url: `app/accounting/clients/${ids.nativeClientId}/native-sources/new`, as: 'partner' },
  // docs/parity D-P5: the client page leads to the engagement that still waits for its Engagement Partner.
  { path: 'app/clients/:id', url: `app/clients/${ids.clientId}`, as: 'partner', gate: 'Progress requires supported task and lifecycle evidence. No percentage is available.' },
  { path: 'app/engagements/:id/partner', url: `app/engagements/${ids.accountsId}/partner`, as: 'partner' },
];

type Role = 'admin' | 'partner' | 'finance' | 'quality';
type Sessions = Record<Role, { session: string; xsrf: string }>;

/**
 * Opens each route in the built apps/ui against the fixture origin, signed in as its role. A screen passes when its
 * page heading shows, no error state or page error appears, no UI read answers 5xx or 403, it stays on its route and
 * it fits a 390 px viewport. Screenshots at 1440 and 390 px go to dist/parity-screens.
 */
async function renderScreens(origin: string, root: string, sessions: Sessions, screens: readonly ScreenRoute[]) {
  const { chromium } = await import('@playwright/test');
  const out = resolve('dist/parity-screens');
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ headless: true, args: ['--disable-dev-shm-usage'] });
  const results: { path: string; as: Role; heading: string | null; problems: string[]; pending: string | null }[] = [];
  try {
    for (const route of screens) {
      const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1440, height: 900 } });
      const { session, xsrf } = sessions[route.as];
      await context.addCookies([
        { name: 'auditsphere_session', value: encodeURIComponent(session), url: origin, httpOnly: true, sameSite: 'Lax' },
        { name: 'XSRF-TOKEN', value: xsrf, url: origin, sameSite: 'Strict' },
      ]);
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', error => problems.push('page error: ' + error.message.slice(0, 160)));
      page.on('response', response => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/api/ui/') && (response.status() >= 500 || response.status() === 403))
          problems.push(`${response.request().method()} ${url.pathname} answered ${response.status()}`);
      });
      await page.route('**/ui/**', async handled => {
        const url = new URL(handled.request().url());
        if (url.origin !== origin) return handled.abort();
        if (!url.pathname.startsWith('/ui/')) return handled.continue();
        const file = resolve(root, handled.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(4));
        if (!file.startsWith(root + sep)) return handled.abort();
        return handled.fulfill({ path: file });
      });
      let heading: string | null = null;
      try {
        await page.goto(origin + '/ui/' + (route.url ?? route.path), { timeout: 30_000 });
        const h1 = page.locator('h1').first();
        await h1.waitFor({ state: 'visible', timeout: 25_000 });
        heading = (await h1.innerText()).trim();
      } catch { problems.push('no page heading'); }
      // Let client-side redirects and the first reads settle before judging the page.
      if (route.redirect) await page.waitForURL(url => url.pathname === '/ui/' + route.redirect, { timeout: 15_000 }).catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => undefined);
      try { await page.locator('mat-progress-bar[mode="indeterminate"]').first().waitFor({ state: 'detached', timeout: 15_000 }); }
      catch { problems.push('still loading after 15 s'); }
      if (route.path === 'app/audit/library') {
        if (!await page.getByRole('heading', { name: 'No library version', exact: true }).isVisible())
          problems.push('missing empty library state');
        if (await page.locator('audit-program-library form, audit-program-library a[href$="/independent-catalogue"]').count())
          problems.push('catalogue actions visible without an active policy');
      }
      if (route.path === 'app/quality-reviews') {
        await page.getByRole('button', { name: 'Open Statutory audit 2026 for Pearl Trading WLL', exact: true }).click();
        await page.getByLabel('Is this client a public-interest entity?').selectOption({ label: 'Yes: bank' });
        await page.getByLabel('What this was checked against').fill('Central bank licence register.');
        await page.getByRole('button', { name: 'Record marker', exact: true }).click();
        await page.getByText('Marker version 1 recorded.').waitFor({ timeout: 15_000 }).catch(() => problems.push('marker not recorded'));
        const derived = page.getByRole('checkbox', { name: /^Listed company, bank, insurer/ });
        await derived.waitFor({ timeout: 15_000 }).catch(() => undefined);
        if (!await page.getByRole('navigation', { name: 'Workspace navigation' }).getByRole('link', { name: 'Quality reviews', exact: true }).isVisible())
          problems.push('no navigation entry');
        if (!await derived.isChecked().catch(() => false) || !await derived.isDisabled().catch(() => false)) problems.push('recorded criterion not fixed');
      }
      if (route.path === 'app/engagements/:id') {
        // R23-D03: the quality reviews step above marked this client as a bank, so its accounts cannot be approved.
        const panel = page.getByRole('region', { name: 'Other services to this audit client' });
        await panel.getByText('This client: public-interest entity (bank).').waitFor({ timeout: 15_000 }).catch(() => problems.push('no service independence panel'));
        if (!await panel.getByText('The firm prepares no accounts for a listed or other public-interest audit client.').isVisible()) problems.push('public-interest refusal not shown');
        await panel.getByLabel('Accounts preparation engagement').selectOption({ label: 'Accounts 2026, 2026-01-01 to 2026-12-31' });
        const answer = panel.getByLabel('Do you approve independence for this work?');
        if (!await answer.getByRole('option', { name: 'Approve', exact: true }).evaluate((option: HTMLOptionElement) => option.disabled)) problems.push('approval offered for a public-interest client');
        await answer.selectOption({ label: 'Do not approve, or withdraw the approval' });
        await panel.getByLabel('Threats considered and safeguards').fill('The client is a bank, so the firm declines this work.');
        await panel.getByRole('button', { name: 'Record decision', exact: true }).click();
        await panel.getByText('Decision revision 1 recorded.').waitFor({ timeout: 15_000 }).catch(() => problems.push('independence decision not recorded'));
        if (!await page.getByText('ISAs, before the revised fraud and going-concern standards', { exact: true }).isVisible()) problems.push('standards edition not shown');
      }
      if (route.path === 'app/clients/:id' &&
          !await page.getByRole('link', { name: 'Choose the Engagement Partner: Accounts Preparation, 2026-01-01 to 2026-12-31', exact: true }).isVisible())
        problems.push('no way to the engagement without an Engagement Partner');
      if (route.path === 'app/engagements/:id/partner') {
        await page.getByLabel('Partner', { exact: true }).selectOption({ label: 'Casey Colleague' });
        await page.getByRole('checkbox', { name: /^I reviewed the role and its access/ }).check();
        await page.getByRole('button', { name: 'Choose Engagement Partner', exact: true }).click();
        const result = page.getByRole('heading', { name: 'Casey Colleague is the Engagement Partner', exact: true });
        await result.waitFor({ timeout: 15_000 }).catch(() => problems.push('Engagement Partner not recorded'));
        if (!await result.evaluate(heading => heading === document.activeElement).catch(() => false)) problems.push('the result did not take the focus');
      }
      for (const message of await page.locator('.state-error').allInnerTexts()) if (message.trim() !== route.gate) problems.push('error state: ' + message.trim().slice(0, 160));
      const at = new URL(page.url()).pathname;
      if (at !== '/ui/' + (route.redirect ?? route.url ?? route.path)) problems.push('ended at ' + at);
      const name = (route.url ?? route.path).replace(/[^a-z0-9]+/gi, '-');
      await page.screenshot({ path: resolve(out, `${name}-1440.png`), fullPage: true }).catch(() => undefined);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(250);
      // The usable width excludes the scrollbar. Comparing with the full 390 px hid a page that wider fonts pushed over the edge in CI.
      if (!await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1).catch(() => true)) {
        // Name the innermost elements that cross the right edge, so a width problem can be traced to its markup.
        const culprits = await page.evaluate(() => {
          const edge = document.documentElement.clientWidth + 1;
          // Content inside a scrolling container may cross the edge without widening the page.
          const scrolls = (el: HTMLElement | null): boolean => !!el && el !== document.body &&
            (getComputedStyle(el).overflowX !== 'visible' || scrolls(el.parentElement));
          const wide = [...document.body.querySelectorAll<HTMLElement>('*')].filter(el => el.getBoundingClientRect().right > edge && !scrolls(el.parentElement));
          return wide.filter(el => !wide.some(other => other !== el && el.contains(other))).slice(0, 4).map(el =>
            `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${[...el.classList].slice(0, 2).map(c => '.' + c).join('')} ${Math.round(el.getBoundingClientRect().right)}px`);
        }).catch(() => [] as string[]);
        problems.push(`wider than 390 px${culprits.length ? ` (${culprits.join(', ')})` : ''}`);
      }
      await page.screenshot({ path: resolve(out, `${name}-390.png`), fullPage: true }).catch(() => undefined);
      await context.close();
      const unique = [...new Set(problems)];
      results.push({ path: route.path, as: route.as, heading, problems: unique, pending: route.pending ?? null });
      console.log(`SCREEN ${unique.length ? (route.pending ? 'PENDING' : 'FAIL') : 'PASS'} /${route.path}${route.label ? ` (${route.label})` : ''} as ${route.as} | ${heading ?? '-'}${unique.length ? ' | ' + unique.join('; ') : ''}`);
    }
  } finally {
    await browser.close();
  }
  writeFileSync(resolve(out, 'summary.json'), JSON.stringify(results, null, 2));
  return results.filter(r => r.problems.length && !r.pending).map(r => `/${r.path}: ${r.problems.join('; ')}`);
}


/** A minimal valid RGBA PNG, as the commercial suites register signature and seal specimens. */
function png(width: number, height: number, shade = 0x7f): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'ascii');
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4), shade); for (let r = 0; r < height; r++) raw[r * (1 + width * 4)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A one-page unencrypted PDF standing in for the client's signed engagement letter. */
function syntheticPdf(label: string) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${label.length + 2} >>\nstream\n% ${label}\nendstream`];
  const parts = ['%PDF-1.7\n']; const offsets: number[] = []; let length = Buffer.byteLength(parts[0]!);
  for (let index = 0; index < objects.length; index++) {
    offsets.push(length); const object = `${index + 1} 0 obj\n${objects[index]}\nendobj\n`; parts.push(object); length += Buffer.byteLength(object);
  }
  parts.push(`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map(offset => `${offset.toString().padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`);
  return Buffer.from(parts.join(''), 'ascii');
}

test('ported Angular screens render against a seeded fixture for the role that may use them', { timeout: 900_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_screens').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'screen-render-token', AUTH_PROVIDER: 'development', WORKFLOW_EXPERIENCE_ENABLED: 'true',
      AUDITSPHERE_NATIVE_BOOKKEEPING_ENABLED: 'true', AUDITSPHERE_NATIVE_MANUAL_POSTING_ENABLED: 'true' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 120_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server') as Record<string, unknown> & typeof import('@auditsphere/server');
    const { db, fixtureUser, createStaffSession, staffXsrfToken, StaffSessionGuard } = server;
    disconnect = () => db.$disconnect();
    const { capabilities, qualityReviewCapabilities } = await import('@auditsphere/contracts');

    // One firm with an administrator and a firm-wide Partner holding every capability except the quality partner's, a client and an engagement.
    const firmId = randomUUID(), admin = randomUUID(), colleague = randomUUID(), finance = randomUUID(), quality = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Screens & Partners' } });
    await db.user.create({ data: { id: fixtureUser, email: 'pat@screens.example', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: admin, email: 'ada@screens.example', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: colleague, email: 'casey@screens.example', displayName: 'Casey Colleague', role: 'APPROVER' } });
    // The source FinanceManager and FinanceReviewer: a billing user with firm-wide practice grants (D-P17).
    await db.user.create({ data: { id: finance, email: 'fin@screens.example', displayName: 'Farah Finance', role: 'BILLING' } });
    for (const capability of ['ENGAGEMENT_READ', 'PRACTICE_READ', 'PRACTICE_MANAGE', 'PRACTICE_POST', 'EXTERNAL_COMMUNICATION_READ'])
      await db.roleGrant.create({ data: { userId: finance, capability, firmId, grantedBy: colleague, reason: 'firm-wide finance' } });
    await db.roleGrant.create({ data: { userId: admin, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'firm administrator' } });
    // R23-D09: the quality partner decides from outside the engagement, so this is a separate person.
    await db.user.create({ data: { id: quality, email: 'quinn@screens.example', displayName: 'Quinn Quality', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: quality, capability: 'EQR_DECIDE', firmId, grantedBy: admin, reason: 'quality partner' } });
    for (const capability of capabilities.filter(item => !(qualityReviewCapabilities as readonly string[]).includes(item)))
      await db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, grantedBy: colleague, reason: 'firm-wide Partner' } });
    const clientId = randomUUID(), engagementId = randomUUID();
    await db.client.create({ data: { id: clientId, firmId, name: 'Pearl Trading WLL' } as never });
    await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Statutory audit 2026', serviceRoute: 'FinancialStatementAudit', state: 'PORTAL_ACTIVE_PLANNING',
      serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId, role: 'APPROVER' } });
    await db.rateCardVersion.create({ data: { id: randomUUID(), firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR',
      ratePerHour: '750', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });

    const controllers = Object.entries(server).filter(([name, value]) => name.endsWith('Controller') && typeof value === 'function').map(([, value]) => value as new (...args: never[]) => unknown);
    const application = await NestFactory.create<NestFastifyApplication>((() => {
      // Controllers take their injected services from the domain services modules, as in the application.
      const services = Object.entries(server).filter(([name]) => name.endsWith('ServicesModule')).map(([, value]) => value as new () => unknown);
      class ScreensModule {}
      Module({ imports: services, controllers, providers: [StaffSessionGuard] })(ScreensModule);
      return ScreensModule;
    })(), new FastifyAdapter({ bodyLimit: 16_000_000 }), { logger: false });
    // The API's own multipart limits; its per-address rate limits are left out because one browser opens every screen.
    await application.register(multipart as never, { limits: { fileSize: 15_000_000, files: 1, fields: 0, parts: 1 } });
    application.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'api/setup/{*splat}', 'auth/{*splat}'] });
    app = application;
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const sessions = Object.fromEntries(await Promise.all((['admin', 'partner', 'finance', 'quality'] as const).map(async role => {
      const { sessionToken } = await createStaffSession(role === 'admin' ? admin : role === 'finance' ? finance : role === 'quality' ? quality : fixtureUser);
      return [role, { session: sessionToken, xsrf: staffXsrfToken(sessionToken) }] as const;
    }))) as Sessions;
    // The fixture itself is sound: both sessions read the session endpoint.
    for (const { session, xsrf } of Object.values(sessions)) {
      const response = await fetch(`${origin}/api/ui/session`, { headers: { cookie: `auditsphere_session=${encodeURIComponent(session)}; XSRF-TOKEN=${xsrf}` } });
      assert.equal(response.status, 200, await response.text());
    }

    // A qualified lead, its accepted opportunity and a priced, independently reviewed proposal (as the commercial suites build it).
    const partnerCookie = `auditsphere_session=${encodeURIComponent(sessions.partner.session)}; XSRF-TOKEN=${sessions.partner.xsrf}`;
    const post = async (path: string, body?: unknown) => {
      const response = await fetch(`${origin}/api/ui/${path}`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { cookie: partnerCookie, 'x-xsrf-token': sessions.partner.xsrf, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } });
      assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
      return response.status === 204 ? null : response.json();
    };
    await db.roleGrant.create({ data: { userId: colleague, capability: 'COMMERCIAL_MANAGE', firmId, grantedBy: fixtureUser, reason: 'firm-wide reviewer' } });
    await db.firmCommercialProfile.create({ data: {
      id: randomUUID(), firmId, version: 1n, legalName: 'Screens & Partners', address: 'West Bay, Doha', contactEmail: 'office@screens.example', contactPhone: '+974 4000 0000',
      accentColorHex: '#0F4C81', closingText: 'We look forward to working with you.', firmHistoryAndRegistrations: 'Founded 2001.', industryCredentials: 'Trading sector.',
      auditMethodology: 'Risk-based.', createdByUserId: fixtureUser, createdAt: new Date(),
    } });
    const leadId = randomUUID(), prospectId = randomUUID(), opportunityId = randomUUID();
    await db.lead.create({ data: { id: leadId, firmId, source: 'EMAIL', legalName: 'Gulf Trading WLL', contactName: 'Noor Salem', contactEmail: 'noor@gulf.example', status: 'QUALIFIED', createdBy: fixtureUser } });
    await db.client.create({ data: { id: prospectId, firmId, name: 'Gulf Trading WLL', legalName: 'Gulf Trading WLL', commercialStatus: 'PROSPECT' } });
    await db.opportunity.create({ data: {
      id: opportunityId, firmId, leadId, acceptanceClientId: prospectId, discoveryIdentitySha256: 'a'.repeat(64), serviceRoute: 'FinancialStatementAudit',
      entityScope: 'Audit of Gulf Trading WLL.', periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), entityScopeConfirmedByUserId: fixtureUser,
      entityScopeConfirmedAt: new Date(), ownerUserId: fixtureUser, stage: 'DISCOVERY',
    } });
    const prospect = await db.client.findUniqueOrThrow({ where: { id: prospectId } });
    const decisionId = randomUUID();
    await db.clientAcceptanceDecision.create({ data: {
      id: decisionId, firmId, clientId: prospectId, opportunityId, path: 'NEW_CLIENT', generation: prospect.inputGeneration, serviceRoute: 'FinancialStatementAudit',
      decision: 'Accepted', decidedByUserId: colleague, decidedAt: new Date(),
      opportunityBasisSha256: server.opportunityBasisSha256(await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId } }), prospect),
    } as never });
    const rateCard = await db.rateCardVersion.findFirstOrThrow({ where: { firmId } });
    const { id: proposalId } = await post(`opportunities/${opportunityId}/proposals`, {
      expectedRevision: '0', serviceProfile: 'IFRS audit', scope: 'Audit of Gulf Trading WLL.', exclusions: 'Tax filings', deliverables: 'Audit report', dependencies: '',
      fee: '15000', currency: 'QAR', periodStart: '2026-01-01', periodEnd: '2026-12-31', timeline: 'Fieldwork in February',
    }) as { id: string };
    const { id: quotationId } = await post(`proposals/${proposalId}/quotation`, {
      proposalRevision: '1', revision: '0', complexity: '1.1', risk: '5', discount: '0', nonStandardTerms: false, note: null,
      lines: [{ role: 'Audit Manager', activity: 'General', hours: '10.5', rateCardId: rateCard.id }],
    }) as { id: string };
    await post(`quotations/${quotationId}/submit`);
    await server.reviewProposal({ sessionId: randomUUID(), userId: colleague, firmId, generation: '1', staff: true, displayName: null, email: 'casey@screens.example' }, proposalId);
    // Dispatched, accepted by the prospect's contact, converted to a client, and its fee agreement created.
    const partnerActor = { sessionId: randomUUID(), userId: fixtureUser, firmId, generation: '1', staff: true, displayName: null, email: 'pat@screens.example' };
    const documentInput = { quotationId, profileVersion: '1', reviewed: true, teamCvs: null, timeline: null };
    await post(`proposals/${proposalId}/documents/quotation`, documentInput);
    await post(`proposals/${proposalId}/sent`);
    const offer = (await db.commercialNotification.findFirstOrThrow({ where: { proposalId } })).offerSha256!;
    await post(`proposals/${proposalId}/response`, { decision: 'ACCEPTED', channel: 'EMAIL', offerSha256: offer, respondentName: 'Noor Salem',
      respondentEmail: 'noor@gulf.example', evidenceReference: 'Signed email' });
    await db.clientContact.create({ data: { firmId, clientId: prospectId, name: 'Noor Salem', email: 'noor@gulf.example', contactRole: 'Finance Director', clientPrimary: true, createdBy: fixtureUser } });
    const conversion = `proposals/${proposalId}/client-conversion`;
    const conversionPreview = (await post(`${conversion}/preview`, { requestId: randomUUID(), fields: { legalName: 'Gulf Trading WLL', commercialName: null,
      registrationNumber: null, jurisdiction: null, restrictedProfile: null } }) as { value: { requestId: string; fields: unknown; reviewBasis: string; requestHash: string } }).value;
    await post(conversion, { requestId: conversionPreview.requestId, fields: conversionPreview.fields, reviewBasis: conversionPreview.reviewBasis,
      requestHash: conversionPreview.requestHash, reviewed: true });
    const { id: agreementId } = await server.createFeeAgreement(partnerActor, proposalId, { reviewed: true });
    // The Partner is staffed on the converted client too, so its workspace context opens for them.
    const prospectEngagement = (await db.engagement.create({ data: { firmId, clientId: prospectId, name: 'Statutory audit 2026', serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId: prospectId, engagementId: prospectEngagement, role: 'APPROVER' } });
    // The engagement letter is authorized, dispatched, accepted and its signed copy verified, as the billing suite does,
    // so finance can raise the agreed advance invoice for the invoice screen.
    await server.registerSignature(partnerActor, png(240, 80));
    await server.registerFirmSeal(partnerActor, png(120, 120, 0x30));
    const { id: letterId } = await post(`proposals/${proposalId}/documents/letter`, documentInput) as { id: string };
    const letterSha256 = (await db.commercialDocument.findFirstOrThrow({ where: { id: letterId } })).sha256Hex;
    const letter = `proposals/${proposalId}/documents/${letterId}`;
    await post(`${letter}/authorization`, { letterSha256, reviewed: true });
    const signatory = (await db.clientContact.create({ data: { firmId, clientId: prospectId, name: 'Mona Saleh', email: 'mona@gulf.example',
      contactRole: 'Finance Director', signatoryAuthority: 'Board resolution 2026/04', createdBy: fixtureUser } })).id;
    await db.clientContactRouting.create({ data: { firmId, clientId: prospectId, clientContactId: signatory, purpose: 'COMMERCIAL', isPrimaryForPurpose: true, createdBy: fixtureUser } });
    const { id: dispatchId } = await post(`${letter}/dispatch`, { letterSha256, channel: 'EMAIL', evidenceReference: 'Sent from the partner mailbox', reviewed: true }) as { id: string };
    const dispatchedAt = (await db.correspondenceDispatchRecord.findUniqueOrThrow({ where: { id: dispatchId } })).dispatchedAt;
    const acceptedAt = new Date(Math.max(Date.now(), dispatchedAt.getTime()) + 5).toISOString();
    await new Promise(done => setTimeout(done, 20));
    const { id: letterAcceptanceId } = await post(`${letter}/acceptance`, { dispatchRecordId: dispatchId, letterSha256, channel: 'SIGNED_LETTER',
      evidenceReference: 'Signed letter received by courier', acceptedAt, reviewed: true }) as { id: string };
    const signed = syntheticPdf('signed by Mona Saleh');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(signed)], { type: 'application/pdf' }), 'signed-letter.pdf');
    form.append('letterSha256', letterSha256);
    const upload = await fetch(`${origin}/api/ui/${letter}/acceptance/${letterAcceptanceId}/signed-pdf`, { method: 'POST', body: form,
      headers: { cookie: partnerCookie, 'x-xsrf-token': sessions.partner.xsrf } });
    assert.ok(upload.ok, `signed letter upload: ${upload.status} ${await upload.clone().text()}`);
    const { id: signedPdfId } = await upload.json() as { id: string };
    await post(`${letter}/acceptance/${letterAcceptanceId}/signed-pdfs/${signedPdfId}/verification`, {
      letterSha256, pdfSha256: createHash('sha256').update(signed).digest('hex'), reason: 'Signature matches the board resolution on file.', reviewed: true });
    const financeCookie = `auditsphere_session=${encodeURIComponent(sessions.finance.session)}; XSRF-TOKEN=${sessions.finance.xsrf}`;
    const advance = await fetch(`${origin}/api/ui/fee-agreements/${agreementId}/advance-invoice`, { method: 'POST', body: JSON.stringify({ reviewed: true }),
      headers: { cookie: financeCookie, 'x-xsrf-token': sessions.finance.xsrf, 'content-type': 'application/json' } });
    assert.ok(advance.ok, `advance invoice: ${advance.status} ${await advance.clone().text()}`);
    const { id: invoiceId } = await advance.json() as { id: string };
    // Finance posts the advance invoice under an approved profile and records the full advance; the Partner links the
    // agreement to the engagement and activates it, as the fee payment suite does. The activated audit opens the native
    // findings, populations and other record screens.
    const financeCall = async (path: string, body?: unknown) => {
      const response = await fetch(`${origin}/api/ui/${path}`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { cookie: financeCookie, 'x-xsrf-token': sessions.finance.xsrf, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } });
      assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
      return response.status === 204 ? null : response.json();
    };
    const checker = randomUUID();
    await db.user.create({ data: { id: checker, email: 'rana@screens.example', displayName: 'Rana Reviewer', role: 'BILLING' } });
    await db.roleGrant.create({ data: { userId: checker, capability: 'PRACTICE_POST', firmId, grantedBy: fixtureUser, reason: 'finance reviewer' } });
    const checkerActor = { sessionId: randomUUID(), userId: checker, firmId, generation: '1', staff: true, displayName: null, email: 'rana@screens.example' };
    const financeProfile = (await financeCall('finance/profile', { functionalCurrency: 'QAR', profileKind: 'TEST' }) as {
      value: { id: string; draftBasisSha256: string } }).value;
    await server.approveFinanceProfile(checkerActor, financeProfile.id, { expectedRevision: 1, expectedDraftBasisSha256: financeProfile.draftBasisSha256 });
    await financeCall(`finance/invoices/${invoiceId}/submit`);
    await server.approveInvoice(checkerActor, invoiceId);
    await financeCall(`finance/invoices/${invoiceId}/post`);
    const advanceMilestone = await db.feeMilestone.findFirstOrThrow({ where: { agreementId, kind: 'ADVANCE' } });
    await financeCall(`fee-agreements/${agreementId}/advance-payment`, { amount: advanceMilestone.amount.toFixed(2), reference: 'TT-1001',
      reviewed: true, receivedAt: new Date(Date.now() - 60_000).toISOString() });
    await post(`fee-agreements/${agreementId}/engagement`, { engagementId: prospectEngagement, reviewed: true });
    const activationReview = `engagements/${prospectEngagement}/activation-review`;
    const eligible = await (await fetch(`${origin}/api/ui/${activationReview}`, { headers: { cookie: partnerCookie } })).json() as { reviewBasis: string };
    const activationIntent = { requestId: randomUUID(), reviewBasis: eligible.reviewBasis };
    const activationPreview = (await post(`${activationReview}/preview`, activationIntent) as { value: { requestHash: string } }).value;
    await post(activationReview, { ...activationIntent, reviewed: true, expectedRequestHash: activationPreview.requestHash });
    const { value: { findingId } } = await post(`engagements/${prospectEngagement}/audit-plan/findings`, { findingType: 'Control deficiency',
      impactDescription: 'Bank reconciliations were not reviewed monthly.', monetaryAmount: null }) as { value: { findingId: string } };
    const { value: { populationId } } = await post(`engagements/${prospectEngagement}/audit-plan/populations`, { purpose: 'Revenue cut-off testing',
      assertion: 'Cut-off', sourceReceiptReference: 'Sales ledger export December 2026', extractionParameters: 'Invoices dated 15 to 31 December 2026',
      rowCount: 120, monetaryControlTotal: '480000.000000', currency: 'QAR' }) as { value: { populationId: string } };
    // A client whose books are kept in AuditSphere: the bookkeeping acceptance is answered and decided through the acceptance
    // workspace (evidence files beyond the first are stored as the acceptance suite stores them, to stay under the upload
    // limit), then the Partner sets up its native bookkeeping profile, as the client acceptance suite does.
    const nativeClient = (await db.client.create({ data: { firmId, name: 'Corniche Retail WLL', legalName: 'Corniche Retail WLL', commercialStatus: 'PROSPECT' } })).id;
    const nativeSeat = (await db.engagement.create({ data: { firmId, clientId: nativeClient, name: 'Corniche bookkeeping', state: 'PORTAL_ACTIVE_PLANNING' } })).id;
    await db.membership.create({ data: { firmId, clientId: nativeClient, engagementId: nativeSeat, userId: fixtureUser, role: 'APPROVER' } });
    const bank = server.acceptanceQuestionBanks.CE;
    for (const q of bank)
      await post(`clients/${nativeClient}/acceptance/answers/${q.code}`, { answer: q.answerType === 'TEXT' ? 'Reviewed with the client.' : q.adverseAnswer === 'YES' ? 'No' : 'Yes',
        evidence: `Reference ${q.code}`, generation: '1', revision: '0' });
    const firstEvidence = bank.find(q => q.requiresEvidence)!;
    const uploaded = await questionUpload(origin, nativeClient, partnerCookie, sessions.partner.xsrf)(firstEvidence.code);
    assert.equal(uploaded.status, 200, await uploaded.clone().text());
    await db.acceptanceQuestionEvidence.createMany({ data: bank.filter(q => q.requiresEvidence && q.code !== firstEvidence.code)
      .map(q => prerequisiteEvidence(firmId, nativeClient, fixtureUser, q.code)) });
    await post(`clients/${nativeClient}/acceptance/decision`, { serviceRoute: 'BOOKKEEPING', decision: 'Accepted', generation: '1',
      rationale: 'Reviewed the bookkeeping acceptance answers and their evidence.' });
    const mandate = await db.clientAcceptanceDecision.findFirstOrThrow({ where: { firmId, clientId: nativeClient } });
    await post(`accounting/clients/${nativeClient}/profile`, { profileId: null, revision: '0', reviewed: true, jurisdiction: 'Qatar', currency: 'QAR',
      fiscalMonth: 12, fiscalDay: 31, sourceSystem: 'AuditSphere native ledger', sourceIdentifier: 'CORNICHE-BOOKS', sourceMode: 'NATIVE_BOOKKEEPING',
      acceptanceDecisionId: mandate.id });
    const nativeProfile = await (await fetch(`${origin}/api/ui/accounting/clients/${nativeClient}`, { headers: { cookie: partnerCookie } })).json() as {
      nativeBookkeepingSetup: { active: boolean } };
    assert.equal(nativeProfile.nativeBookkeepingSetup.active, true);
    // Its books: a chart published by an independent reviewer, a native period, an independently approved opening and a
    // captured native trial balance, through the same commands as the client acceptance suite.
    const books = `accounting/clients/${nativeClient}`;
    const bookReviewer = randomUUID();
    await db.user.create({ data: { id: bookReviewer, email: 'ola@screens.example', displayName: 'Ola Reviewer', role: 'REVIEWER' } });
    await db.membership.create({ data: { firmId, clientId: nativeClient, engagementId: nativeSeat, userId: bookReviewer, role: 'REVIEWER' } });
    await db.roleGrant.createMany({ data: [
      { firmId, userId: bookReviewer, capability: 'PRACTICE_READ', grantedBy: fixtureUser },
      ...['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'FIELDWORK_FINALIZE', 'NATIVE_OPERATIONAL_OPENING_APPROVE', 'NATIVE_OPERATIONAL_JOURNAL_REVIEW', 'NATIVE_OPERATIONAL_JOURNAL_POST']
        .map(capability => ({ firmId, clientId: nativeClient, userId: bookReviewer, capability, grantedBy: fixtureUser, reason: 'Native books reviewer' })),
    ] });
    const reviewerToken = (await createStaffSession(bookReviewer)).sessionToken;
    const reviewerAuth = { cookie: `auditsphere_session=${reviewerToken}; XSRF-TOKEN=${staffXsrfToken(reviewerToken)}`, 'x-xsrf-token': staffXsrfToken(reviewerToken) };
    const asReviewer = async (path: string, body?: unknown) => {
      const response = await fetch(`${origin}/api/ui/${path}`, { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { ...reviewerAuth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } });
      assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
      return response.status === 204 ? null : response.json();
    };
    const { id: chartId } = await post(`${books}/charts`, { latestVersion: '0', sourceScope: 'Corniche Retail chart', effectiveFrom: '2026-01-01', reviewed: true }) as { id: string };
    await post(`${books}/charts/${chartId}/accounts`, { version: '1', reviewed: true, accounts: [
      { stableIdentity: 'corniche-cash', accountCode: '101', accountName: 'Cash at bank', accountType: 'ASSET', isPosting: true, normalBalance: 'DEBIT' },
      { stableIdentity: 'corniche-equity', accountCode: '301', accountName: 'Share capital', accountType: 'EQUITY', isPosting: true, normalBalance: 'CREDIT' },
      { stableIdentity: 'corniche-sales', accountCode: '410', accountName: 'Retail sales', accountType: 'INCOME', isPosting: true, normalBalance: 'CREDIT' },
    ] });
    const { digest: chartDigest } = await asReviewer(`${books}/charts/${chartId}/publication`) as { digest: string };
    await asReviewer(`${books}/charts/${chartId}/publish`, { version: '1', digest: chartDigest, reviewed: true });
    const nativeProfileId = (await db.accountingProfileRevision.findFirstOrThrow({ where: { firmId, clientId: nativeClient } })).profileId;
    const { id: nativePeriodId } = await post(`${books}/periods`, { nativeProfileId, acceptanceDecisionId: mandate.id, code: 'NATIVE-2026',
      start: '2026-01-01', end: '2026-12-31', basis: 'STATUTORY', currency: 'QAR', reviewed: true }) as { id: string };
    const { id: openingId } = await post(`${books}/operational-opening-balances`, { periodId: nativePeriodId, periodRevision: '1', asOfDate: '2026-01-01',
      currency: 'QAR', evidenceReference: 'Opening worksheet from the prior accountant', evidenceSha256: 'b'.repeat(64), reviewed: true, openItems: [],
      lines: [{ accountCode: '101', debit: '50000.000000', credit: '0.000000' }, { accountCode: '301', debit: '0.000000', credit: '50000.000000' }] }) as { id: string };
    const openingView = await fetch(`${origin}/api/ui/${books}/operational-opening-balances/${nativePeriodId}`, { headers: { cookie: partnerCookie } });
    assert.equal(openingView.status, 200, await openingView.clone().text());
    const { manifestSha256 } = await openingView.json() as { manifestSha256: string };
    await asReviewer(`${books}/operational-opening-balances/${openingId}/approve`, { periodRevision: '1', manifestSha256, reviewed: true });
    // One sales journal drafted by the Partner and posted by the independent reviewer, so the ledger has posted lines.
    const { id: journalId } = await post(`${books}/operational-journals`, { periodId: nativePeriodId, acceptanceDecisionId: mandate.id, journalNumber: 'CR-0001',
      description: 'June retail takings', postingDate: '2026-06-30', reviewed: true, lines: [
        { accountCode: '101', description: 'Takings banked', debit: '1250.000000', credit: '0.000000' },
        { accountCode: '410', description: 'Retail sales', debit: '0.000000', credit: '1250.000000' },
      ] }) as { id: string };
    const journal = `${books}/operational-journals/${journalId}`;
    const draftPreview = await fetch(`${origin}/api/ui/${journal}/preview`, { headers: { cookie: partnerCookie } });
    assert.equal(draftPreview.status, 200, await draftPreview.clone().text());
    await post(`${journal}/submit`, { revision: '1', previewDigest: (await draftPreview.json() as { digest: string }).digest, reviewed: true });
    const { digest: reviewDigest } = await asReviewer(`${journal}/preview`) as { digest: string };
    await asReviewer(`${journal}/post`, { commandId: randomUUID(), revision: '2', previewDigest: reviewDigest, reviewed: true,
      reason: 'Agreed to the June bank deposit slips.' });
    const capture = { clientId: nativeClient, engagementId: nativeSeat, periodLedgerReviewed: true, requestId: randomUUID(), periodId: nativePeriodId,
      expectedPeriodRevision: '1', asOfDate: '2026-12-31', legalEntityKey: 'CORNICHE-RETAIL', evidenceReference: 'Native ledger at year end',
      reviewed: false, allowActivityOnly: false };
    const { value: tbPreview } = await post(`${books}/native-tb-sources/preview`, capture) as { value: { reviewBasis: string } };
    const { value: { datasetId: nativeDatasetId, sourceIdentityHash } } = await post(`${books}/native-tb-sources/seal`, { ...capture, reviewBasis: tbPreview.reviewBasis, reviewed: true }) as {
      value: { datasetId: string; sourceIdentityHash: string } };
    const ledgerCapture = { clientId: nativeClient, engagementId: nativeSeat, periodLedgerReviewed: true, requestId: randomUUID(), trialBalanceDatasetId: nativeDatasetId,
      expectedTrialBalanceSourceHash: sourceIdentityHash, evidenceReference: 'Native general ledger at year end', reviewed: false };
    const { value: glPreview } = await post(`${books}/native-gl-sources/preview`, ledgerCapture) as { value: { reviewBasis: string } };
    const { value: { importBatchId: nativeImportBatchId } } = await post(`${books}/native-gl-sources/seal`, { ...ledgerCapture, reviewBasis: glPreview.reviewBasis, reviewed: true }) as {
      value: { importBatchId: string } };
    const nativeSource = await fetch(`${origin}/api/ui/${books}/native-tb-sources/${nativeDatasetId}`, { headers: { cookie: partnerCookie } });
    assert.equal(nativeSource.status, 200, await nativeSource.clone().text());
    const libraryEntryId = await server.createLibraryEntry({ userId: fixtureUser, firmId },
      { code: 'ISA-315', title: 'Identifying risks', category: 'ISA', audience: 'ALL_STAFF', body: 'Understand the entity and its environment.', sourceReference: 'ISA 315 (Revised 2019)' });

    // An external-source accounting profile, a reporting period, an accepted trial balance, an approved mapping and
    // approved materiality for the engagement, built through the same commands as the fee and fieldwork suites.
    const preparer = randomUUID(), reviewer = randomUUID();
    const scope = { firmId, clientId, engagementId };
    await db.user.createMany({ data: [
      { id: preparer, email: 'sam@screens.example', displayName: 'Sam Preparer', role: 'PREPARER' },
      { id: reviewer, email: 'rae@screens.example', displayName: 'Rae Reviewer', role: 'REVIEWER' },
    ] });
    await db.membership.createMany({ data: [{ ...scope, userId: preparer, role: 'PREPARER' }, { ...scope, userId: reviewer, role: 'REVIEWER' }] });
    await db.roleGrant.createMany({ data: [
      ...['FIELDWORK_WRITE', 'ENGAGEMENT_READ'].map(capability => ({ firmId, clientId, userId: preparer, capability, grantedBy: fixtureUser })),
      ...['FIELDWORK_WRITE', 'FIELDWORK_FINALIZE', 'ENGAGEMENT_READ'].map(capability => ({ firmId, clientId, userId: reviewer, capability, grantedBy: fixtureUser })),
      { firmId, userId: reviewer, capability: 'TAXONOMY_MANAGE', grantedBy: fixtureUser },
      { ...scope, userId: reviewer, capability: 'MATERIALITY_MANAGE', grantedBy: fixtureUser },
    ] });
    const credentials = async (userId: string) => {
      const { sessionToken } = await createStaffSession(userId);
      const token = staffXsrfToken(sessionToken);
      return { cookie: `auditsphere_session=${sessionToken}; XSRF-TOKEN=${token}`, 'x-xsrf-token': token };
    };
    const basis = await approveNativePlanningBasisFixture({ origin, clientId, engagementId, approverId: fixtureUser, reviewerId: reviewer,
      preparer: await credentials(preparer), reviewer: await credentials(reviewer), approver: { cookie: partnerCookie, 'x-xsrf-token': sessions.partner.xsrf } });
    // A supplemental procedure authored by a preparer and published by the Partner; the preparer submits a signed workpaper,
    // the Partner reviews it and raises a review point on it, as the fee payment suite does.
    const auditScope = { firmId, clientId: prospectId, engagementId: prospectEngagement };
    await db.membership.createMany({ data: [{ ...auditScope, userId: preparer, role: 'PREPARER' }, { ...auditScope, userId: reviewer, role: 'REVIEWER' }] });
    await db.roleGrant.createMany({ data: [
      ...['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'NATIVE_MANUAL_PROCEDURE_AUTHOR', 'NATIVE_MANUAL_RESULT_SUBMIT']
        .map(capability => ({ firmId, clientId: prospectId, userId: preparer, capability, grantedBy: fixtureUser, reason: 'Supplemental procedure preparer' })),
      ...['ENGAGEMENT_READ', 'FIELDWORK_WRITE', 'FIELDWORK_FINALIZE']
        .map(capability => ({ firmId, clientId: prospectId, userId: reviewer, capability, grantedBy: fixtureUser, reason: 'Planning reviewer' })),
      { ...auditScope, userId: reviewer, capability: 'MATERIALITY_MANAGE', grantedBy: fixtureUser },
    ] });
    const preparerAuth = await credentials(preparer);
    // The activated audit gets its own approved planning basis, which supplemental procedures are bound to.
    await approveNativePlanningBasisFixture({ origin, clientId: prospectId, engagementId: prospectEngagement, approverId: fixtureUser, reviewerId: reviewer, taxonomyName: 'Synthetic-Planning-Activated',
      preparer: preparerAuth, reviewer: await credentials(reviewer), approver: { cookie: partnerCookie, 'x-xsrf-token': sessions.partner.xsrf } });
    const partnerAuth = { cookie: partnerCookie, 'x-xsrf-token': sessions.partner.xsrf };
    const call = async (auth: Record<string, string>, path: string, body?: unknown) => {
      const response = await fetch(`${origin}/api/ui/${path}`, { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } });
      assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
      return response.status === 204 ? null : response.json();
    };
    const manual = `engagements/${prospectEngagement}/native-manual-procedures`;
    const authoring = { requestId: randomUUID(), code: 'MANUAL-CASH-01', title: 'Cash count observation', wording: 'Observe the year-end petty cash count.',
      rationale: 'Petty cash is not covered by the adopted programme.' };
    const authoringPreview = await call(preparerAuth, `${manual}/definitions/preview`, authoring) as { reviewBasis: string };
    const { definitionId } = await call(preparerAuth, `${manual}/definitions`, { ...authoring, reviewed: true, reviewBasis: authoringPreview.reviewBasis }) as { definitionId: string };
    const decide = async (kind: 'PUBLISH' | 'APPLICABLE', publicationId: string | null) => {
      const item = { requestId: randomUUID(), definitionId, kind, publicationId, rationale: 'Reviewed the supplemental procedure wording.' };
      const preview = await call(partnerAuth, `${manual}/decisions/preview`, item) as { reviewBasis: string };
      return call(partnerAuth, `${manual}/decisions`, { ...item, reviewed: true, reviewBasis: preview.reviewBasis }) as Promise<{ recordId: string }>;
    };
    await decide('APPLICABLE', (await decide('PUBLISH', null)).recordId);
    const procedure = `procedures/${definitionId}/commands`;
    type Basis = { definitionRevision: number; inputGeneration: number; currentResultRevision: number };
    const pins = (basis: Basis) => ({ expectedDefinitionRevision: basis.definitionRevision, expectedInputGeneration: basis.inputGeneration,
      expectedResultRevision: basis.currentResultRevision });
    const { basis: submitBasis } = await call(preparerAuth, `${procedure}/state`) as { basis: Basis };
    const submission = { reviewed: false, expectedRequestHash: null, ...pins(submitBasis), action: 'SUBMIT_RESULT', requestId: randomUUID(), resultId: null,
      workPerformed: 'Attended the petty cash count on 31 December.', conclusion: 'Cash agreed to the float.', structuredResultJson: JSON.stringify({ observation: 'Counted QAR 2,000 against a QAR 2,000 float.' }),
      evidenceReferences: ['COUNT-SHEET-1'], evidenceSelections: [{ kind: 'MANUAL_REFERENCE', manualReference: 'COUNT-SHEET-1', observation: 'Counted QAR 2,000.' }],
      decision: null, comment: null };
    const { value: submitPreview } = await call(preparerAuth, `${procedure}/preview`, submission) as { value: { requestHash: string } };
    const { value: { resultId } } = await call(preparerAuth, `${procedure}/actions`, { ...submission, reviewed: true, expectedRequestHash: submitPreview.requestHash }) as {
      value: { resultId: string } };
    const { basis: reviewBasisState } = await call(partnerAuth, `${procedure}/state`) as { basis: Basis };
    const resultReview = { reviewed: false, expectedRequestHash: null, ...pins(reviewBasisState), action: 'REVIEW_RESULT', requestId: randomUUID(), resultId,
      workPerformed: null, conclusion: null, structuredResultJson: null, evidenceReferences: null, evidenceSelections: null,
      decision: 'REVIEWED', comment: 'Reviewed the signed count workpaper.' };
    const { value: reviewPreview } = await call(partnerAuth, `${procedure}/preview`, resultReview) as { value: { requestHash: string } };
    const { value: { workpaperId } } = await call(partnerAuth, `${procedure}/actions`, { ...resultReview, reviewed: true, expectedRequestHash: reviewPreview.requestHash }) as {
      value: { workpaperId: string } };
    const points = `audit/native-supplemental-workpapers/${workpaperId}/review-points`;
    const raise = { requestId: randomUUID(), expectedTargetRevision: '1', fields: { significant: true, comment: 'Attach the signed count sheet.' }, reviewed: false };
    const { value: raisePreview } = await call(partnerAuth, `${points}/preview`, raise) as { value: { reviewBasis: string; requestHash: string } };
    const { value: { reviewPoint: { reviewPointId } } } = await call(partnerAuth, points, { ...raise, reviewed: true, reviewBasis: raisePreview.reviewBasis,
      expectedRequestHash: raisePreview.requestHash }) as { value: { reviewPoint: { reviewPointId: string } } };
    // A retained bank reconciliation on the approved trial balance, stored as the period intake suite stores one
    // (its preparation command needs a separate general ledger source), so the reconciliation evidence screen opens.
    const reportingPeriod = await db.clientReportingPeriod.findUniqueOrThrow({ where: { id: String(basis.period) } });
    const bankRow = await db.periodDatasetRow.findFirstOrThrow({ where: { datasetId: String(basis.dataset) }, orderBy: { accountCode: 'asc' } });
    const reconciliationId = randomUUID();
    await db.retainedReconciliation.create({ data: {
      id: reconciliationId, firmId, clientId, engagementId, periodId: reportingPeriod.id, area: 'BANK', trialBalanceDatasetId: String(basis.dataset),
      accountSelection: bankRow.accountCode, asOfDate: reportingPeriod.endDate, agingBasis: 'POSTING', agingBucketRuleVersion: '1',
      sourceTotal: '100.000000', glTotal: '100.000000', residual: '0.000000', sourceHash: 'd'.repeat(64), status: 'UNRECONCILED', revision: 1n,
      inputGeneration: (await db.client.findUniqueOrThrow({ where: { id: clientId } })).inputGeneration, createdByUserId: preparer, createdAt: new Date(),
    } });
    const reconciliationRead = await fetch(`${origin}/api/ui/accounting/reconciliations/${reconciliationId}`, { headers: { cookie: partnerCookie } });
    assert.equal(reconciliationRead.status, 200, await reconciliationRead.clone().text());

    // R23-D03: the firm also prepares this audit client's accounts, so the engagement page asks its Engagement Partner about independence.
    const accountsId = (await db.engagement.create({ data: { firmId, clientId, name: 'Accounts 2026', serviceRoute: 'AccountsPreparation', state: 'LEAD_INGESTION',
      periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } })).id;
    // Its own Engagement Partner can be the colleague, whose certification the administrator verified.
    const certificate = { id: randomUUID(), firmId, userId: colleague, name: 'ACCA', issuer: 'ACCA', expiresOn: null, recordedAt: new Date('2026-01-02T00:00:00Z'), recordedByUserId: colleague };
    await db.staffCertification.create({ data: certificate });
    await db.staffCertificationReview.create({ data: {
      id: randomUUID(), firmId, certificationId: certificate.id, revision: 1n, requestId: randomUUID(), requestDigest: 'a'.repeat(64), subjectUserId: colleague,
      sourceName: certificate.name, sourceIssuer: certificate.issuer, sourceExpiresOn: null, sourceRecordedAt: certificate.recordedAt, sourceRecordedByUserId: colleague,
      sourceDigest: server.certificationSourceDigest(certificate), decision: 'VERIFIED', reviewedByUserId: admin, reviewedAt: new Date('2026-01-03T00:00:00Z'),
      evidenceReference: 'Register extract', reason: 'Checked against the register',
    } });
    await db.practiceStaffGradeAssignment.create({ data: { firmId, userId: fixtureUser, grade: 'ENGAGEMENT_PARTNER', effectiveFrom: new Date('2020-01-01'), assignedBy: colleague } });
    await db.engagementStaffAssignment.create({ data: { id: randomUUID(), firmId, clientId, engagementId, userId: fixtureUser, staffingLevel: 'ENGAGEMENT_PARTNER',
      membershipRole: 'APPROVER', assignedAt: new Date(), assignedByUserId: colleague } });

    // The CI installer fetches Playwright's headless shell; any installed Chromium build will do.
    const cache = process.env['PLAYWRIGHT_BROWSERS_PATH'] || join(homedir(), '.cache', 'ms-playwright');
    if (!existsSync(cache) || !readdirSync(cache).some(entry => entry.startsWith('chromium'))) {
      // Only the CI browser shard installs Chromium; it must run there.
      assert.notEqual(process.env['GITHUB_ACTIONS'], 'true', 'Chromium is required for the screen render checks in CI');
      console.log('Screen render checks skipped: no Chromium in this environment.');
      return;
    }
    if (!existsSync('dist/ui/browser/index.html'))
      execFileSync(process.execPath, ['--bun', 'node_modules/@angular/cli/bin/ng.js', 'build', 'ui'], { stdio: 'inherit', timeout: 600_000 });
    const failures = await renderScreens(origin, resolve('dist/ui/browser'), sessions, [...routes, ...recordRoutes({ clientId, engagementId, accountsId, proposalId, prospectId, decisionId, libraryEntryId: String(libraryEntryId), agreementId, invoiceId, findingId, populationId, reconciliationId, activatedEngagementId: prospectEngagement, nativeClientId: nativeClient, nativeDatasetId, nativeImportBatchId, reviewPointId, periodId: String(basis.period), datasetId: String(basis.dataset) })]);
    assert.deepEqual(failures, [], 'Screens that did not render cleanly');
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
