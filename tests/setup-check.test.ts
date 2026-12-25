import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configurationProblems, readConfiguration } from '../packages/server/src/platform/config.js';
import { checkSetup } from '../packages/server/src/platform/setup-check.js';
import { virusScanner } from '../apps/api/tests/evidence-storage-fixture.js';

const secret = 'never-shown-secret-value';
const live = { NODE_ENV: 'production', DATABASE_URL: `postgresql://api:${secret}@127.0.0.1:1/audit?sslmode=verify-full`, REDIS_URL: `redis://:${secret}@127.0.0.1:1`,
  AUTH_PROVIDER: 'entra', STORAGE_PROVIDER: 'graph', NOTIFICATION_PROVIDER: 'graph', WEB_ORIGIN: 'http://audit.example.test',
  M365_TENANT_ID: '11111111-1111-4111-8111-111111111111', M365_CLIENT_ID: '22222222-2222-4222-8222-222222222222', M365_CLIENT_SECRET: secret } as NodeJS.ProcessEnv;

it('[D33] names every wrong or missing setting at once and no value', () => {
  const problems = configurationProblems(live);
  expect(problems).toEqual([
    'Production WEB_ORIGIN requires HTTPS',
    'Missing production configuration: ENTRA_API_AUDIENCE, ENTRA_API_SCOPE, ENTRA_BROWSER_CLIENT_ID, ENTRA_BROWSER_API_SCOPE, ENTRA_BROWSER_REDIRECT_URI, ' +
      'SHAREPOINT_DRIVE_ID, SHAREPOINT_FOLDER_ID, ONEDRIVE_DRIVE_ID, ONEDRIVE_FOLDER_ID, CLAMAV_HOST, CLAMAV_PORT, OBSERVABILITY_METRICS_TOKEN, PORTAL_SECOND_STEP_KEY',
    'Graph notifications require separate M365_MAIL credentials and M365_NOTIFICATION_SENDER',
  ]);
  expect(() => readConfiguration(live)).toThrow(problems.join('; '));
  expect(configurationProblems({ ...live, DATABASE_URL: secret })[0]).toBe('Invalid configuration keys: DATABASE_URL');
});

it('[D33] tries every service that the settings name and says what to do', async () => {
  const pages = mkdtempSync(join(tmpdir(), 'setup-check-')), scanner = await virusScanner();
  try {
    mkdirSync(join(pages, 'ui/browser'), { recursive: true });
    writeFileSync(join(pages, 'ui/browser/index.html'), '');
    const asked: string[] = [];
    const microsoft = (async (url: string, init: RequestInit) => {
      asked.push(url);
      return String(init.body).includes('mail-app') ? Response.json({ error_description: 'AADSTS7000222: expired' }, { status: 401 }) : Response.json({ access_token: secret });
    }) as unknown as typeof fetch;
    const settings = { ...live, CLAMAV_HOST: process.env.CLAMAV_HOST, CLAMAV_PORT: process.env.CLAMAV_PORT, WEB_ROOT: pages,
      M365_MAIL_TENANT_ID: live.M365_TENANT_ID, M365_MAIL_CLIENT_ID: 'mail-app', M365_MAIL_CLIENT_SECRET: secret };
    const findings = await checkSetup(settings, { fetch: microsoft });
    const about = (item: string) => { const found = findings.find(finding => finding.item === item)!; return `${found.state}: ${found.text}`; };
    expect(about('Database')).toStartWith('problem: Not reached (ECONNREFUSED)');
    expect(about('Database version')).toStartWith('off: Not compared');
    expect(about('Redis')).toStartWith('problem: Not reached');
    expect(about('Virus scanner')).toStartWith('ok: ');
    expect(about('Web pages')).toBe('problem: No built pages in web/browser below WEB_ROOT. Run "bun run build".');
    expect(about('Microsoft 365 files')).toStartWith('ok: ');
    expect(about('E-mail')).toBe('problem: The secret has expired. Create a new one and set M365_MAIL_CLIENT_SECRET.');
    expect(about('Signing of reports')).toStartWith('off: ');
    expect(asked).toHaveLength(2);
    expect(JSON.stringify(findings)).not.toContain(secret);
  } finally { await scanner.close(); rmSync(pages, { recursive: true, force: true }); }
});
