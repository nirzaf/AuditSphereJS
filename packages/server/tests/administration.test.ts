import { test, expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { discoveryInput, summary } from '../src/modules/microsoft365/operation-discovery.js';
import { runtime } from '../src/modules/microsoft365/administration.js';
import { revocation } from '../src/modules/microsoft365/access-revocation.js';
import { proposal } from '../src/modules/microsoft365/access-assignment.js';

test('assignment preview only accepts unconfirmed review input without caller-supplied authority', () => {
  const valid = { userId: randomUUID(), role: 'Staff', scopeKind: 'CLIENT', clientId: randomUUID(),
    engagementId: null, groupId: null, replacesGrantId: null, effectiveFrom: null, expiresAt: null,
    reason: '  Team change  ', confirmScopeExpansion: false };
  expect(proposal.parse(valid).reason).toBe('Team change');
  for (const patch of [{ confirmScopeExpansion: true }, { reason: '    ' }, { role: 'ADMIN' }, { firmId: randomUUID() },
    { expiresAt: 'tomorrow' }, { capability: 'PRACTICE_POST' }, { userId: 'invalid' }])
    expect(proposal.safeParse({ ...valid, ...patch }).success).toBe(false);
});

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
  const row = { id: randomUUID(), clientId: randomUUID(), type: 'Import', state: 'UNKNOWN', unknownCode: 'private details', errorCode: null,
    result: { secret: 'hidden' }, attemptCount: 2, startedAt: new Date(), updatedAt: new Date(), providerRetryAt: null, rearmedAt: null, cancellationDisposition: null };
  expect(summary(row)).toEqual({ id: row.id, kind: row.type, status: 'RESULT_UNCERTAIN', attemptCount: 2,
    nextAttemptAt: null, errorCode: null, cancellationDisposition: null });
  expect(summary({ ...row, state: 'FAILED', errorCode: 'AUTHORIZATION_REVOKED' }).status).toBe('AUTHORIZATION_BLOCKED');
});
