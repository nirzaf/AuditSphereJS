import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { inventoryOf, startedApi } from './route-inventory.js';

const cli = resolve('node_modules/prisma', JSON.parse(readFileSync('node_modules/prisma/package.json', 'utf8')).bin.prisma);
/** One line per route: what each refused caller is told. Refresh deliberately with UPDATE_ROUTE_BASELINE=1. */
const baseline = new URL('./route-refusals-baseline.txt', import.meta.url);
const ORIGIN = 'http://127.0.0.1:4200';
const ID = '00000000-0000-4000-8000-000000000001';
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * Every registered route is called without a session, with a forged one, with an expired or revoked one, with the other
 * principal's session and without its CSRF token. The answers are pinned, so a change to how access is enforced cannot
 * alter a status, a code or a message unnoticed, and no route outside the public allowlist may answer an anonymous caller.
 */
test('every route refuses callers it must refuse, with the recorded answer', { timeout: 420_000 }, async () => {
  const container = await new PostgreSqlContainer('postgres:18.6').withDatabase('auditsphere_route_refusals')
    .withUsername('test_owner').withPassword(randomBytes(24).toString('hex')).start();
  let close: (() => Promise<void>) | undefined;
  try {
    const uri = container.getConnectionUri();
    const env = { NODE_ENV: 'test', SERVICE_NAME: 'integration', DATABASE_URL: uri, MIGRATION_DATABASE_URL: uri,
      AUTH_PROVIDER: 'development', DEV_AUTH_ENABLED: 'true', DEV_AUTH_TOKEN: randomUUID(), WEB_ORIGIN: ORIGIN };
    execFileSync(process.execPath, [cli, 'migrate', 'deploy'], { env: { ...process.env, ...env }, timeout: 90_000, stdio: 'pipe' });
    Object.assign(process.env, env);
    delete process.env['OBSERVABILITY_METRICS_TOKEN'];

    const started = await startedApi();
    const { db, fixtureUser, staffXsrfToken, STAFF_SESSION_COOKIE, STAFF_XSRF_COOKIE } = await import('@auditsphere/server');
    close = async () => { await started.app.close(); await db.$disconnect(); };
    const server = started.app.getHttpAdapter().getInstance();
    server.log.level = 'silent';

    const firm = randomUUID(), portalUser = randomUUID();
    await db.firm.create({ data: { id: firm, name: 'Route refusal firm' } });
    await db.user.create({ data: { id: fixtureUser, email: 'partner@refusals.test', displayName: 'Refusal Partner', role: 'APPROVER' } });
    await db.roleGrant.create({ data: { userId: fixtureUser, capability: 'ENGAGEMENT_READ', firmId: firm, grantedBy: fixtureUser, reason: 'Route refusal fixture' } as never });
    await db.portalUser.create({ data: { id: portalUser, email: 'client@refusals.test', mustChangePassword: false } });
    const past = new Date(Date.now() - 60_000), future = new Date(Date.now() + 3_600_000);
    const sessions = async (given: { expiresAt: Date; revokedAt?: Date }) => {
      // A session must have been created before it expired or was revoked.
      const state = { ...given, createdAt: new Date(past.getTime() - 3_600_000) };
      const staff = randomBytes(32).toString('hex'), portal = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
      await db.staffSession.create({ data: { userId: fixtureUser, tokenHash: sha256(staff), ...state } });
      await db.portalSession.create({ data: { portalUserId: portalUser, tokenHash: sha256(portal), csrfHash: sha256(csrf), mustChangePassword: false, ...state } });
      return { staff, portal, csrf };
    };
    const live = await sessions({ expiresAt: future });
    const expired = await sessions({ expiresAt: past });
    const revoked = await sessions({ expiresAt: future, revokedAt: past });
    const unknown = { staff: 'a'.repeat(64), portal: 'b'.repeat(64), csrf: 'c'.repeat(64) };

    type Session = typeof live;
    const staffHeaders = (s: Session, csrf = true) => ({ cookie: `${STAFF_SESSION_COOKIE}=${s.staff}; ${STAFF_XSRF_COOKIE}=${staffXsrfToken(s.staff)}`,
      origin: ORIGIN, ...(csrf ? { 'x-xsrf-token': staffXsrfToken(s.staff) } : {}) });
    const portalHeaders = (s: Session, csrf = true) => ({ cookie: `auditsphere_portal_session=${s.portal}; auditsphere_portal_csrf=${s.csrf}`,
      origin: ORIGIN, ...(csrf ? { 'x-csrf-token': s.csrf } : {}) });
    const forged = (origin: string, csrf: string) => ({
      cookie: `${STAFF_SESSION_COOKIE}=${unknown.staff}; auditsphere_portal_session=${unknown.portal}; auditsphere_portal_csrf=${unknown.csrf}`,
      origin, 'x-csrf-token': csrf, 'x-xsrf-token': csrf, authorization: 'Bearer forged',
    });

    const inventory = inventoryOf(started);
    const lines: string[] = [];
    const served: string[] = [];
    let call = 0;
    for (const route of inventory.routes) {
      // Readiness needs Redis and is covered by the shell suite.
      if (route.path === '/health/ready') continue;
      const access = route.access!;
      const staffSide = access === 'staff-session' || access === 'internal-identity' || access === 'internal-engagement';
      const portalSide = access === 'portal-session' || access === 'portal-upload';
      const unsafe = route.method !== 'GET';
      const callers: Array<[string, Record<string, string>]> = [
        ['anonymous', {}],
        ['forged', forged(ORIGIN, unknown.csrf)],
        ['forged-bad-origin', forged('https://elsewhere.invalid', 'd'.repeat(64))],
      ];
      if (staffSide) callers.push(['portal-principal', portalHeaders(live)]);
      if (portalSide) callers.push(['staff-principal', staffHeaders(live)]);
      if (access === 'staff-session') {
        callers.push(['expired', staffHeaders(expired)], ['revoked', staffHeaders(revoked)]);
        if (unsafe) callers.push(['no-csrf', staffHeaders(live, false)]);
      }
      if (access === 'portal-session') {
        callers.push(['expired', portalHeaders(expired)], ['revoked', portalHeaders(revoked)]);
        if (unsafe) callers.push(['no-csrf', portalHeaders(live, false)]);
      }
      // Guarded staff routes refuse before reading input; elsewhere the order of input and session checks matters.
      if (!staffSide && access !== 'public') callers.push(['anonymous-malformed', {}], ['forged-malformed', forged(ORIGIN, unknown.csrf)]);
      const url = route.path.replaceAll(':chunkIndex', '0').replace(/:[A-Za-z]+/g, ID);
      const malformedUrl = route.path.replace(/:[A-Za-z]+/g, 'not-an-id') + '?page=x&pageSize=-1&unexpected=1';
      const answers: string[] = [];
      for (const [caller, headers] of callers) {
        call += 1;
        const malformed = caller.endsWith('-malformed');
        const response = await server.inject({ method: route.method as 'GET', url: malformed ? malformedUrl : url,
          headers: malformed && unsafe ? { ...headers, 'content-type': 'application/json' } : headers,
          ...(malformed && unsafe ? { payload: '{"unexpected":1}' } : {}),
          remoteAddress: `10.${call >> 16 & 255}.${call >> 8 & 255}.${call & 255}` });
        const type = String(response.headers['content-type'] ?? '');
        const body = /json/.test(type) && response.body ? response.json() as Record<string, unknown> : {};
        const problem = (body['error'] ?? body) as { code?: unknown; message?: unknown; title?: unknown };
        const cookies = [response.headers['set-cookie'] ?? []].flat().map(cookie => cookie.split('=')[0]).join(',');
        const text = problem.message ?? problem.title;
        answers.push([caller, response.statusCode, problem.code, typeof text === 'string' ? text : JSON.stringify(text), cookies ? 'sets ' + cookies : '']
          .filter(part => part !== undefined && part !== '').join(' '));
        // Outside the public allowlist no refused caller is ever served or redirected.
        if (access !== 'public' && response.statusCode < 400) served.push(caller + ' ' + route.method + ' ' + route.path + ' ' + response.statusCode);
      }
      lines.push(route.method + ' ' + route.path + ' | ' + answers.join(' | '));
    }
    if (process.env['UPDATE_ROUTE_BASELINE']) writeFileSync(baseline, lines.join('\n') + '\n');
    assert.deepEqual(lines, readFileSync(baseline, 'utf8').trimEnd().split('\n'));
    assert.deepEqual(served, []);
  } finally {
    await close?.();
    await container.stop();
  }
});
