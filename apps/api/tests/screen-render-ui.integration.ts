import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);

/** The routes the parity matrix listed without rendered-workflow evidence that open without a record id. */
const routes = [
  { path: 'app/administration', as: 'admin' }, { path: 'app/administration/users', as: 'admin' },
  { path: 'app/administration/oversight-access', as: 'admin' }, { path: 'app/administration/microsoft365', as: 'admin' },
  { path: 'app/administration/microsoft365/tenant-connection', as: 'admin' }, { path: 'app/operations', as: 'admin' },
  { path: 'app/profile', as: 'partner' }, { path: 'app/work', as: 'partner' }, { path: 'app/overview', as: 'partner' },
  { path: 'app/audit/library', as: 'partner' }, { path: 'app/library', as: 'partner' },
  { path: 'app/finance', as: 'partner' }, { path: 'app/finance/books', as: 'partner' },
  { path: 'app/finance/fee-agreements', as: 'partner' }, { path: 'app/finance/invoices', as: 'partner' },
  { path: 'app/finance/receivables-aging', as: 'partner' }, { path: 'app/finance/end-of-service', as: 'partner' },
  { path: 'app/accounting/evidence', as: 'partner' }, { path: 'app/accounting/rollforward', as: 'partner' },
  { path: 'app/accounting/restatements', as: 'partner' }, { path: 'app/accounting/reviews', as: 'partner' },
  { path: 'app/accounting/differences', as: 'partner' },
  { path: 'app/practice/time', as: 'partner' }, { path: 'app/practice/workflow-templates', as: 'partner' },
  { path: 'app/practice/reminder-rules', as: 'partner' }, { path: 'app/practice/rate-cards', as: 'partner' },
  { path: 'app/practice/resources', as: 'partner' }, { path: 'app/practice/analytics', as: 'partner' },
  { path: 'app/practice/commercial-settings', as: 'partner' }, { path: 'app/practice/pipeline', as: 'partner' },
  { path: 'app/practice/leads', as: 'partner' },
] as const;

test('ported Angular screens render against a seeded fixture for the role that may use them', { timeout: 900_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_screens').withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
  let disconnect: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { ...process.env, NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri, DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: 'screen-render-token', AUTH_PROVIDER: 'development' };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env, timeout: 120_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    const server = await import('@auditsphere/server') as Record<string, unknown> & typeof import('@auditsphere/server');
    const { db, fixtureUser, createStaffSession, staffXsrfToken, StaffSessionGuard } = server;
    disconnect = () => db.$disconnect();
    const { capabilities } = await import('@auditsphere/contracts');

    // One firm with an administrator and a firm-wide Partner holding every capability, a client and an engagement.
    const firmId = randomUUID(), admin = randomUUID(), colleague = randomUUID();
    await db.firm.create({ data: { id: firmId, name: 'Screens & Partners' } });
    await db.user.create({ data: { id: fixtureUser, email: 'pat@screens.example', displayName: 'Pat Partner', role: 'APPROVER' } });
    await db.user.create({ data: { id: admin, email: 'ada@screens.example', displayName: 'Ada Admin', role: 'ADMIN' } });
    await db.user.create({ data: { id: colleague, email: 'casey@screens.example', displayName: 'Casey Colleague', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: admin, capability: 'ENGAGEMENT_READ', firmId, grantedBy: fixtureUser, reason: 'firm administrator' } });
    for (const capability of capabilities)
      await db.roleGrant.create({ data: { userId: fixtureUser, capability, firmId, grantedBy: colleague, reason: 'firm-wide Partner' } });
    const clientId = randomUUID(), engagementId = randomUUID();
    await db.client.create({ data: { id: clientId, firmId, name: 'Pearl Trading WLL' } as never });
    await db.engagement.create({ data: { id: engagementId, firmId, clientId, name: 'Statutory audit 2026', serviceRoute: 'FinancialStatementAudit',
      serviceProfileId: 'standard', periodStart: new Date('2026-01-01T00:00:00Z'), periodEnd: new Date('2026-12-31T00:00:00Z') } });
    await db.membership.create({ data: { userId: fixtureUser, firmId, clientId, engagementId, role: 'APPROVER' } });
    await db.rateCardVersion.create({ data: { id: randomUUID(), firmId, version: 1n, role: 'Audit Manager', activity: 'General', currency: 'QAR',
      ratePerHour: '750', status: 'APPROVED', createdByUserId: colleague, createdAt: new Date(), approvedByUserId: fixtureUser, approvedAt: new Date() } });

    const controllers = Object.entries(server).filter(([name, value]) => name.endsWith('Controller') && typeof value === 'function').map(([, value]) => value as new (...args: never[]) => unknown);
    app = await NestFactory.create((() => {
      class ScreensModule {}
      Module({ controllers, providers: [StaffSessionGuard] })(ScreensModule);
      return ScreensModule;
    })(), new FastifyAdapter(), { logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/{*splat}', 'api/ui/{*splat}', 'api/commercial/{*splat}', 'api/setup/{*splat}', 'auth/{*splat}'] });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    const sessions = Object.fromEntries(await Promise.all((['admin', 'partner'] as const).map(async role => {
      const { sessionToken } = await createStaffSession(role === 'admin' ? admin : fixtureUser);
      return [role, { session: sessionToken, xsrf: staffXsrfToken(sessionToken) }] as const;
    })));
    // The fixture itself is sound: both sessions read the session endpoint.
    for (const { session, xsrf } of Object.values(sessions)) {
      const response = await fetch(`${origin}/api/ui/session`, { headers: { cookie: `auditsphere_session=${encodeURIComponent(session)}; XSRF-TOKEN=${xsrf}` } });
      assert.equal(response.status, 200, await response.text());
    }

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
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, ['scripts/run-node-test-tool.ts', 'playwright', '--config', 'scripts/parity/screens.config.ts'], {
        env: { ...process.env, SCREEN_FIXTURE: JSON.stringify({ origin, root: resolve('dist/ui/browser'), sessions, routes }) }, stdio: 'inherit' });
      child.once('error', reject);
      child.once('exit', code => code === 0 ? done() : reject(new Error('Screen render checks failed')));
    });
  } finally {
    await app?.close();
    await disconnect?.();
    await container.stop();
  }
});
