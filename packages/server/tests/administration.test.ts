import { test, expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { discoveryInput, summary } from '../src/modules/microsoft365/operation-discovery.js';
import { runtime } from '../src/modules/microsoft365/administration.js';
import { revocation } from '../src/modules/microsoft365/access-revocation.js';

test('revocation requires an explicit review of one grant and a meaningful reason', () => {
  const valid = { grantId: randomUUID(), reviewed: true, groupGrant: false, reason: '  Transfer complete  ' };
  expect(revocation.parse(valid).reason).toBe('Transfer complete');
  for (const invalid of [{ reviewed: false }, { reason: '      ' }, { groupGrant: true }, { reason: 'a'.repeat(1001) },
    { grantId: 'unknown' }, { firmId: randomUUID() }, { userId: randomUUID() }]) {
    expect(revocation.safeParse({ ...valid, ...invalid }).success).toBe(false);
  }
});

test('administration runtime never infers persisted safety or production simulation from environment flags', () => {
  const firmId = randomUUID();
  expect(runtime(firmId, { NODE_ENV: 'production', STORAGE_PROVIDER: 'graph', DEV_AUTH_ENABLED: 'true' })).toEqual({
    firmId, environment: 'Production', safetyStateRecorded: false, operatingMode: null, deploymentEpoch: null,
    externalEffectsEnabled: true, simulationAdaptersAllowed: false,
  });
});

test('operation discovery enforces bounded pages, exact identities and cursor scope', () => {
  const firmId = randomUUID(), operationId = randomUUID();
  const cursor = Buffer.from(JSON.stringify({ firmId, state: null, upper: { id: operationId, at: new Date().toISOString() }, after: null })).toString('base64url');
  expect(discoveryInput(firmId, { cursor }).anchor?.upper.id).toBe(operationId);
  for (const raw of [{ operationId, cursor }, { state: 'DEAD_LETTER', cursor }, { operationId, state: 'RESULT_UNCERTAIN' },
    { pageSize: '51' }, { pageSize: '0' }, { cursor: 'bad' }, { state: 'QUEUED' }, { firmId }, { operationId: 'bad' }]) {
    expect(() => discoveryInput(firmId, raw)).toThrow();
  }
  expect(() => discoveryInput(randomUUID(), { cursor })).toThrow();
});

test('operation read models redact payloads and unsafe error descriptions', () => {
  const row = { id: randomUUID(), type: 'Import', state: 'UNKNOWN', unknownCode: 'private details', errorCode: null,
    result: { secret: 'hidden' }, attemptCount: 2, startedAt: new Date() };
  expect(summary(row)).toEqual({ id: row.id, kind: row.type, status: 'RESULT_UNCERTAIN', attemptCount: 2,
    nextAttemptAt: null, errorCode: null, cancellationDisposition: null });
  expect(summary({ ...row, state: 'FAILED', errorCode: 'AUTHORIZATION_REVOKED' }).status).toBe('AUTHORIZATION_BLOCKED');
});
