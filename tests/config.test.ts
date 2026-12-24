import { it, expect } from 'bun:test';
import { readConfiguration } from '../packages/server/src/platform/config.js';
const base = { DATABASE_URL: 'postgresql://localhost/test', REDIS_URL: 'redis://localhost' };
it('rejects production demo credentials without exposing secrets', () => {
  expect(() => readConfiguration({ ...base, NODE_ENV: 'production', DEV_AUTH_TOKEN: 'sensitive-value' })).toThrow('Development authentication');
  expect(() => readConfiguration({ ...base, DATABASE_URL: 'sensitive-value' })).toThrow('DATABASE_URL');
});
it('bounds pools and requires complete production providers', () => {
  expect(() => readConfiguration({ ...base, DATABASE_POOL_MAX: '1000' })).toThrow('DATABASE_POOL_MAX');
  expect(() => readConfiguration({ ...base, NODE_ENV: 'production' })).toThrow('Entra identity');
  expect(readConfiguration(base).DATABASE_POOL_MAX).toBe(10);
});
it('treats empty optional Graph mail environment fields as unset while keeping opt-in configuration strict', () => {
  const generatedLocalEnvironment = {
    ...base, NOTIFICATION_PROVIDER: 'disabled', M365_MAIL_TENANT_ID: '', M365_MAIL_CLIENT_ID: '', M365_MAIL_CLIENT_SECRET: '', M365_NOTIFICATION_SENDER: '',
  };
  expect(readConfiguration(generatedLocalEnvironment).NOTIFICATION_PROVIDER).toBe('disabled');
  expect(() => readConfiguration({ ...generatedLocalEnvironment, NOTIFICATION_PROVIDER: 'graph' })).toThrow('Graph notifications require separate M365_MAIL credentials');
});
it('requires Graph storage and rejects the local RustFS/S3 fixture in production', () => {
  const production = { ...base, NODE_ENV: 'production', AUTH_PROVIDER: 'entra', WEB_ORIGIN: 'https://auditsphere.example.test' };
  expect(() => readConfiguration({ ...production, STORAGE_PROVIDER: 'local-s3' })).toThrow('Production requires Entra identity and Graph storage');
  expect(() => readConfiguration({ ...production, STORAGE_PROVIDER: 'graph' })).toThrow('Missing production configuration: M365_TENANT_ID');
});
it('requires a generated metrics scrape token when configured', () => {
  const token = 't041-generated-metrics-token-0123456789';
  expect(() => readConfiguration({ ...base, OBSERVABILITY_METRICS_TOKEN: 'replace-with-generated-metrics-token' })).toThrow('OBSERVABILITY_METRICS_TOKEN');
  expect(readConfiguration({ ...base, OBSERVABILITY_METRICS_TOKEN: token }).OBSERVABILITY_METRICS_TOKEN).toBe(token);
  expect(readConfiguration({ ...base, OBSERVABILITY_METRICS_TOKEN: '' }).OBSERVABILITY_METRICS_TOKEN).toBeUndefined();
});
it('requires a generated key for the sign-in apps of client contacts, in production and only in the API', () => {
  expect(() => readConfiguration({ ...base, PORTAL_SECOND_STEP_KEY: 'replace-with-generated-key-of-32-characters' })).toThrow('PORTAL_SECOND_STEP_KEY');
  expect(() => readConfiguration({ ...base, PORTAL_SECOND_STEP_KEY: 'x'.repeat(31) })).toThrow('PORTAL_SECOND_STEP_KEY');
  expect(readConfiguration({ ...base, PORTAL_SECOND_STEP_KEY: '' }).PORTAL_SECOND_STEP_KEY).toBeUndefined();
  const api = { ...base, NODE_ENV: 'production', SERVICE_NAME: 'auditsphere-api', DATABASE_URL: 'postgresql://api@localhost/audit?sslmode=verify-full',
    AUTH_PROVIDER: 'entra', STORAGE_PROVIDER: 'graph', WEB_ORIGIN: 'https://app.example.test', OBSERVABILITY_METRICS_TOKEN: 'x'.repeat(32),
    ...Object.fromEntries(['M365_TENANT_ID', 'M365_CLIENT_ID', 'M365_CLIENT_SECRET', 'ENTRA_API_AUDIENCE', 'ENTRA_API_SCOPE', 'ENTRA_BROWSER_CLIENT_ID',
      'ENTRA_BROWSER_API_SCOPE', 'ENTRA_BROWSER_REDIRECT_URI', 'SHAREPOINT_DRIVE_ID', 'SHAREPOINT_FOLDER_ID', 'ONEDRIVE_DRIVE_ID', 'ONEDRIVE_FOLDER_ID'].map(key => [key, 'fixture'])),
    CLAMAV_HOST: 'clamav', CLAMAV_PORT: '3310' };
  expect(() => readConfiguration(api)).toThrow(/^Missing production configuration: PORTAL_SECOND_STEP_KEY$/);
  expect(readConfiguration({ ...api, PORTAL_SECOND_STEP_KEY: 'k'.repeat(32) }).PORTAL_SECOND_STEP_KEY).toBe('k'.repeat(32));
});
it('accepts only an exact HTTP(S) web origin for the credentialed CORS allowlist', () => {
  expect(() => readConfiguration({ ...base, WEB_ORIGIN: 'https://auditsphere.example.test/workspace' })).toThrow('WEB_ORIGIN');
  expect(() => readConfiguration({ ...base, WEB_ORIGIN: 'ftp://auditsphere.example.test' })).toThrow('WEB_ORIGIN');
  expect(readConfiguration({ ...base, WEB_ORIGIN: 'https://auditsphere.example.test' }).WEB_ORIGIN).toBe('https://auditsphere.example.test');
});

it('[OPS-01] requires and validates the production worker connection without an API credential', () => {
  const worker = { ...base, NODE_ENV: 'production', SERVICE_NAME: 'auditsphere-worker' };
  const url = 'postgresql://worker:private-value@localhost/jobs';
  for (const WORKER_DATABASE_URL of [undefined, '', ' ', 'invalid-private-value', 'https://localhost/jobs']) {
    expect(() => readConfiguration({ ...worker, WORKER_DATABASE_URL })).toThrow('WORKER_DATABASE_URL');
  }
  for (const query of ['sslmode=disable', 'sslmode=verify-full&sslmode=no-verify', 'ssl=0', 'ssl=false']) {
    for (const settings of [
      { ...worker, WORKER_DATABASE_URL: url + '?' + query },
      { ...base, NODE_ENV: 'production', DATABASE_URL: url + '?' + query },
    ]) {
      expect(() => readConfiguration(settings)).toThrow(/^Production database TLS must verify the server certificate$/);
    }
  }
  const settings = { ...worker, DATABASE_URL: undefined, WORKER_DATABASE_URL: url + '?sslmode=verify-full' };
  const ready = readConfiguration({ ...settings, AUTH_PROVIDER: 'entra', STORAGE_PROVIDER: 'graph',
    WEB_ORIGIN: 'https://app.example.test', OBSERVABILITY_METRICS_TOKEN: 'x'.repeat(32),
    M365_TENANT_ID: 'fixture', M365_CLIENT_ID: 'fixture', M365_CLIENT_SECRET: 'synthetic',
    ENTRA_API_AUDIENCE: 'fixture', ENTRA_API_SCOPE: 'fixture', ENTRA_BROWSER_CLIENT_ID: 'fixture',
    ENTRA_BROWSER_API_SCOPE: 'fixture', ENTRA_BROWSER_REDIRECT_URI: 'https://app.example.test/auth',
    SHAREPOINT_DRIVE_ID: 'fixture', SHAREPOINT_FOLDER_ID: 'fixture', ONEDRIVE_DRIVE_ID: 'fixture',
    ONEDRIVE_FOLDER_ID: 'fixture', CLAMAV_HOST: 'clamav', CLAMAV_PORT: '3310' });
  expect(ready.DATABASE_URL).toBe(settings.WORKER_DATABASE_URL);
  expect(ready.PORTAL_SECOND_STEP_KEY).toBeUndefined();
  expect(readConfiguration({ ...worker, NODE_ENV: 'test' }).DATABASE_URL).toBe(base.DATABASE_URL);
  expect(readConfiguration({ ...worker, NODE_ENV: 'test', WORKER_DATABASE_URL: url }).DATABASE_URL).toBe(url);
  expect(readConfiguration({ ...base, WORKER_DATABASE_URL: url }).DATABASE_URL).toBe(base.DATABASE_URL);
});

it('[OPS-01] keeps the configured trust root across pg TLS options and rejects conflicts', () => {
  const ca = '/run/private/database ca.pem';
  const settings = { ...base, NODE_ENV: 'production', DATABASE_TLS_CA_FILE: ca };
  for (const query of ['sslrootcert=other', 'sslrootcert=other&sslrootcert=' + encodeURIComponent(ca)]) {
    expect(() => readConfiguration({ ...settings, DATABASE_URL: base.DATABASE_URL + '?' + query }))
      .toThrow(/^Production database TLS has conflicting certificate authorities$/);
  }
});
