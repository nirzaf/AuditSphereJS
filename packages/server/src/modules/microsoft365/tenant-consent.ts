import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { TenantConsentConfig } from '../../platform/tenant-consent-config.js';
import { uuidv7 } from '../practice/firm-ledger.js';
import {
  PERMISSION_MATRIX, TenantRefusal, addEvent, capabilityEnabled, capabilityStatuses, currentAdministrator, currentConnectionId,
  currentConsentAttemptId, tenantOptions, type TenantActor,
} from './tenant-administration.js';

/**
 * Microsoft administrator consent (source TenantConsentService, GraphTenantConsentVerifier and
 * TenantCapabilityService.VerifyAsync; docs/parity C03 and D-P56). The consent callback is only a returned claim: a
 * second, nonce-bound sign-in names the administrator who consented, and only then is consent recorded as verified.
 * State and nonce values are kept as SHA-256 digests and every attempt moves forward once.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const MICROSOFT_ACCOUNT_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const PROTECTED = ['ACTIVE', 'SUSPENDED', 'BLOCKED'];
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const token = () => randomBytes(32).toString('base64url');
const denied = () => new TenantRefusal('scope.denied', 'Tenant consent is unavailable or the session is invalid.');

type AttemptRow = {
  id: string; setupDraftId: string; initiatedByUserId: string; initiatingSessionGeneration: string; initiatorObjectId: string;
  expectedTenantId: string; state: string; expiresAt: Date; identityExpiresAt: Date | null; nonceHash: string | null;
  consentVerifiedAt: Date | null;
};
type Tx = Prisma.TransactionClient;
const lockBy = async (tx: Tx, firmId: string, column: 'stateHash' | 'identityStateHash' | 'id', value: string) =>
  column === 'id' ? tx.$queryRaw<AttemptRow[]>`
      SELECT "id", "setupDraftId", "initiatedByUserId", "initiatingSessionGeneration", "initiatorObjectId", "expectedTenantId",
        "state", "expiresAt", "identityExpiresAt", "nonceHash", "consentVerifiedAt"
      FROM "M365TenantConsentAttempt" WHERE "firmId" = ${firmId}::uuid AND "id" = ${value}::uuid FOR UPDATE`
    : column === 'stateHash' ? tx.$queryRaw<AttemptRow[]>`
      SELECT "id", "setupDraftId", "initiatedByUserId", "initiatingSessionGeneration", "initiatorObjectId", "expectedTenantId",
        "state", "expiresAt", "identityExpiresAt", "nonceHash", "consentVerifiedAt"
      FROM "M365TenantConsentAttempt" WHERE "firmId" = ${firmId}::uuid AND "stateHash" = ${value} FOR UPDATE`
    : tx.$queryRaw<AttemptRow[]>`
      SELECT "id", "setupDraftId", "initiatedByUserId", "initiatingSessionGeneration", "initiatorObjectId", "expectedTenantId",
        "state", "expiresAt", "identityExpiresAt", "nonceHash", "consentVerifiedAt"
      FROM "M365TenantConsentAttempt" WHERE "firmId" = ${firmId}::uuid AND "identityStateHash" = ${value} FOR UPDATE`;

/** Source BeginAsync: a one-use, ten-minute consent attempt for the prepared, unprotected draft of the configured tenant. */
export async function beginConsent(actor: TenantActor, draftId: string, config: TenantConsentConfig, now = new Date()) {
  const tenantId = config.tenantId;
  if (!UUID.test(draftId) || !UUID.test(tenantId) || !UUID.test(config.clientId)) throw denied();
  return db.$transaction(async tx => {
    if (!(await currentAdministrator(actor, tx))) throw denied();
    const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { tenantId: true, entraObjectId: true } });
    if (!user?.entraObjectId || !UUID.test(user.entraObjectId) || user.tenantId?.toLowerCase() !== tenantId) throw denied();
    const draft = await tx.m365SetupDraft.findFirst({ where: { id: draftId.toLowerCase(), firmId: actor.firmId } });
    if (!draft?.connectionRevisionId || PROTECTED.includes(draft.state) || draft.expectedTenantId !== tenantId) throw denied();
    const connection = await tx.m365ConnectionRevision.findFirst({
      where: { id: draft.connectionRevisionId, firmId: actor.firmId, tenantId, state: { notIn: PROTECTED } }, select: { id: true },
    });
    if (!connection) throw denied();
    const state = token();
    const attempt = await tx.m365TenantConsentAttempt.create({ data: {
      id: uuidv7(), firmId: actor.firmId, setupDraftId: draft.id, initiatedByUserId: actor.userId,
      initiatingSessionGeneration: actor.generation, initiatorObjectId: user.entraObjectId.toLowerCase(), expectedTenantId: tenantId,
      applicationClientId: config.clientId, stateHash: sha256(state), createdAt: now, expiresAt: new Date(now.getTime() + ATTEMPT_WINDOW_MS),
    } });
    if (!(await currentAdministrator(actor, tx))) throw denied();
    return { attemptId: attempt.id, state };
  });
}

/** The initiator, in the same sign-in session, still the firm-wide Administrator with the same Microsoft identity. */
async function sameInitiator(tx: Tx, actor: TenantActor, attempt: AttemptRow) {
  if (attempt.initiatedByUserId !== actor.userId || attempt.initiatingSessionGeneration !== actor.generation) return false;
  if (!(await currentAdministrator(actor, tx))) return false;
  const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { tenantId: true, entraObjectId: true } });
  return user?.entraObjectId?.toLowerCase() === attempt.initiatorObjectId && user.tenantId?.toLowerCase() === attempt.expectedTenantId;
}

/** Source CompleteCallbackAsync: records what Microsoft returned. Only a timely, matching grant continues. */
export async function completeConsentCallback(actor: TenantActor, input: {
  state: string; tenant: string | null; adminConsent: boolean; providerError: boolean;
}, now = new Date()): Promise<{ attemptId: string; setupDraftId: string }> {
  if (!input.state.trim() || input.state.length > 256) throw denied();
  const outcome = await db.$transaction(async tx => {
    const attempts = await lockBy(tx, actor.firmId, 'stateHash', sha256(input.state));
    if (attempts.length !== 1) return null;
    const attempt = attempts[0]!;
    if (attempt.state !== 'PENDING' || !(await sameInitiator(tx, actor, attempt))) return null;
    const returned = input.tenant && UUID.test(input.tenant) ? input.tenant.toLowerCase() : null;
    const state = now >= attempt.expiresAt ? 'EXPIRED'
      : input.providerError || !input.adminConsent || returned !== attempt.expectedTenantId ? 'DENIED' : 'RETURNED_UNVERIFIED';
    await tx.m365TenantConsentAttempt.update({ where: { id: attempt.id }, data: { state, returnedAt: now, returnedTenantId: returned } });
    return state === 'RETURNED_UNVERIFIED' ? { attemptId: attempt.id, setupDraftId: attempt.setupDraftId } : null;
  });
  if (!outcome) throw denied();
  return outcome;
}

/** Source BeginIdentityVerificationAsync: one-use state and nonce for the fixed-tenant sign-in, returned once. */
export async function beginIdentityVerification(actor: TenantActor, attemptId: string, now = new Date()) {
  const result = await db.$transaction(async tx => {
    const [attempt] = await lockBy(tx, actor.firmId, 'id', attemptId);
    if (!attempt || attempt.state !== 'RETURNED_UNVERIFIED' || now >= attempt.expiresAt || !(await sameInitiator(tx, actor, attempt))) return null;
    const state = token(), nonce = token();
    await tx.m365TenantConsentAttempt.update({ where: { id: attempt.id }, data: {
      identityStateHash: sha256(state), nonceHash: sha256(nonce), identityExpiresAt: new Date(now.getTime() + ATTEMPT_WINDOW_MS), state: 'IDENTITY_PENDING',
    } });
    return { attemptId: attempt.id, tenantId: attempt.expectedTenantId, state, nonce };
  });
  if (!result) throw denied();
  return result;
}

export type ConsentingAdministrator = { tenantId: string; objectId: string; nonce: string; external: boolean };
export type IdentityDependencies = { fetch?: typeof fetch; keys?: JWTVerifyGetKey };
const keySets = new Map<string, JWTVerifyGetKey>();
function keysFor(config: TenantConsentConfig): JWTVerifyGetKey {
  const url = `${config.authorityRoot}/${config.tenantId}/discovery/v2.0/keys`;
  let keys = keySets.get(url);
  if (!keys) keySets.set(url, keys = createRemoteJWKSet(new URL(url)));
  return keys;
}

/**
 * Source GraphTenantConsentVerifier.RedeemIdentityAsync and ValidateIdToken. The code is redeemed server-side with the
 * Microsoft 365 application's secret; only the ID token is read, and its signature is checked against the tenant's
 * published keys as well as its issuer, audience, tenant, expiry and nonce (D-P56). Anything else in the response is
 * discarded unread, and no error text from Microsoft is kept.
 */
export async function redeemIdentity(config: TenantConsentConfig, code: string, dependencies: IdentityDependencies = {}): Promise<ConsentingAdministrator> {
  const response = await (dependencies.fetch ?? fetch)(`${config.authorityRoot}/${config.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'authorization_code', code,
      redirect_uri: config.identityCallbackUri, scope: 'openid profile',
    }).toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('identity-code-rejected');
  const idToken = ((await response.json()) as { id_token?: unknown }).id_token;
  if (typeof idToken !== 'string') throw new Error('identity-token-missing');
  const issuer = `${config.authorityRoot}/${config.tenantId}/v2.0`;
  const { payload } = await jwtVerify(idToken, dependencies.keys ?? keysFor(config), {
    issuer, audience: config.clientId, algorithms: ['RS256'], requiredClaims: ['exp', 'nonce', 'oid', 'tid'], clockTolerance: 300,
  });
  const tid = payload.tid, oid = payload.oid, nonce = payload.nonce, idp = payload.idp;
  if (typeof tid !== 'string' || !UUID.test(tid) || tid.toLowerCase() !== config.tenantId || tid.toLowerCase() === MICROSOFT_ACCOUNT_TENANT
    || typeof oid !== 'string' || !UUID.test(oid) || typeof nonce !== 'string' || nonce === '') throw new Error('identity-token-invalid');
  // A guest or federated external account carries an idp claim different from the issuer.
  const external = typeof idp === 'string' && idp !== '' && idp.toLowerCase() !== issuer.toLowerCase();
  return { tenantId: tid.toLowerCase(), objectId: oid.toLowerCase(), nonce, external };
}

/**
 * Source CompleteIdentityVerificationAsync. The identity state is consumed before Microsoft is contacted, so a replay can
 * never redeem twice; the attempt becomes CONSENT_VERIFIED only for a work or school identity of the configured tenant
 * that answers the stored nonce. Verified consent records tenant consent evidence and marks the connection's consent
 * verified without promoting the connection itself.
 */
export async function completeIdentityVerification(actor: TenantActor, config: TenantConsentConfig, input: {
  state: string; code: string | null; providerError: boolean;
}, now = new Date(), dependencies: IdentityDependencies = {}): Promise<string> {
  if (!input.state.trim() || input.state.length > 256) throw denied();
  const claimed = await db.$transaction(async tx => {
    const attempts = await lockBy(tx, actor.firmId, 'identityStateHash', sha256(input.state));
    if (attempts.length !== 1) return null;
    const attempt = attempts[0]!;
    if (attempt.state !== 'IDENTITY_PENDING' || attempt.initiatedByUserId !== actor.userId
      || attempt.initiatingSessionGeneration !== actor.generation || !(await currentAdministrator(actor, tx))) return null;
    const expired = !attempt.identityExpiresAt || now >= attempt.identityExpiresAt;
    // DENIED is provisional for a redeemable code; it becomes CONSENT_VERIFIED only after validation.
    const state = expired ? 'EXPIRED' : 'DENIED';
    const mayRedeem = !expired && !input.providerError && !!input.code && input.code.length <= 4096;
    await tx.m365TenantConsentAttempt.update({ where: { id: attempt.id }, data: { state } });
    await addEvent(tx, actor, 'TENANT_CONSENT_IDENTITY_RETURNED', now, {
      oldState: 'IDENTITY_PENDING', newState: state, reason: 'Microsoft identity sign-in returned', result: mayRedeem ? 'REDEEMING' : 'DENIED',
      targetTenantId: attempt.expectedTenantId,
    });
    return { attemptId: attempt.id, tenantId: attempt.expectedTenantId, mayRedeem };
  });
  if (!claimed?.mayRedeem || claimed.tenantId !== config.tenantId) throw denied();

  let identity: ConsentingAdministrator;
  try { identity = await redeemIdentity(config, input.code!, dependencies); }
  catch {
    throw new TenantRefusal('gate.blocked', 'The Microsoft administrator sign-in could not be verified. Start the tenant connection again.');
  }

  const verified = await db.$transaction(async tx => {
    const [current] = await lockBy(tx, actor.firmId, 'id', claimed.attemptId);
    if (!current || current.state !== 'DENIED' || current.consentVerifiedAt !== null || current.initiatedByUserId !== actor.userId
      || !(await currentAdministrator(actor, tx))) return 'denied' as const;
    const expected = current.nonceHash ? Buffer.from(current.nonceHash, 'hex') : null;
    const valid = identity.tenantId === current.expectedTenantId && !identity.external && !!expected
      && expected.length === 32 && timingSafeEqual(Buffer.from(sha256(identity.nonce), 'hex'), expected);
    if (!valid) {
      await addEvent(tx, actor, 'TENANT_CONSENT_IDENTITY_REJECTED', now, {
        oldState: current.state, newState: 'DENIED', reason: 'Wrong tenant, nonce or identity type', result: 'DENIED', targetTenantId: current.expectedTenantId,
      });
      return 'rejected' as const;
    }
    await tx.m365TenantConsentAttempt.update({ where: { id: current.id }, data: {
      state: 'CONSENT_VERIFIED', consentingTenantId: identity.tenantId, consentingObjectId: identity.objectId, consentVerifiedAt: now,
    } });
    const draft = await tx.m365SetupDraft.findFirst({ where: { firmId: actor.firmId, id: current.setupDraftId } });
    const connection = draft?.connectionRevisionId
      ? await tx.m365ConnectionRevision.findFirst({ where: { firmId: actor.firmId, id: draft.connectionRevisionId } }) : null;
    if (draft && connection && connection.state !== 'ACTIVE' && connection.tenantId === current.expectedTenantId) {
      await tx.m365IntegrationVerificationEvidence.create({ data: {
        id: uuidv7(), firmId: actor.firmId, setupDraftId: draft.id, connectionRevisionId: connection.id, resourceKind: 'TENANT',
        resourceId: current.expectedTenantId, operation: 'CONSENT', identityReference: identity.objectId, result: 'PASS',
        evidenceReference: `Admin consent returned for state-bound attempt ${current.id}; consenting administrator authenticated by nonce-bound OIDC`,
        observedAt: now,
      } });
      // The connection's consent is verified; the revision itself is not promoted.
      await tx.m365ConnectionRevision.update({ where: { id: connection.id }, data: { consentState: 'VERIFIED', verifiedAt: now } });
    }
    await addEvent(tx, actor, 'TENANT_CONSENT_VERIFIED', now, {
      oldState: 'IDENTITY_PENDING', newState: 'CONSENT_VERIFIED', reason: 'Tenant administrator consent and identity verified', result: 'VERIFIED',
      targetTenantId: current.expectedTenantId, targetObjectId: identity.objectId,
    });
    return current.id;
  });
  if (verified === 'denied') throw denied();
  if (verified === 'rejected')
    throw new TenantRefusal('scope.denied', 'The Microsoft administrator was not a work or school identity of the configured tenant.');
  return verified;
}

/**
 * Source TenantCapabilityService.VerifyAsync. Sign-in, the selected site and outbound mail are verified elsewhere; every
 * other capability this deployment offers is probed and recorded. This deployment switches all of those off (D-P56), so a
 * check records the request and returns the current statuses without contacting Microsoft.
 */
export async function verifyCapabilities(actor: TenantActor, now = new Date(), env: NodeJS.ProcessEnv = process.env) {
  const options = tenantOptions(env);
  if (!options.tenantId) throw new TenantRefusal('gate.blocked', 'The tenant is not configured.');
  if (!(await currentAdministrator(actor))) throw new TenantRefusal('scope.denied', 'Access denied.');
  const probes = PERMISSION_MATRIX.filter(row => !['SIGN_IN', 'SELECTED_SITE', 'OUTBOUND_MAIL'].includes(row.capability)
    && capabilityEnabled(options, row.capability));
  await db.$transaction(async tx => {
    if (!(await currentAdministrator(actor, tx))) throw new TenantRefusal('scope.denied', 'Access denied.');
    const connectionId = await currentConnectionId(tx, actor.firmId, options.tenantId);
    const consentAttemptId = await currentConsentAttemptId(tx, actor.firmId, options.tenantId, connectionId);
    for (const probe of probes) {
      // No provider probe is configured for these capabilities, so each records as blocked rather than verified.
      await tx.m365TenantCapabilityVerification.create({ data: {
        id: uuidv7(), firmId: actor.firmId, connectionRevisionId: connectionId, consentAttemptId, tenantId: options.tenantId,
        capability: probe.capability, permission: probe.permission, state: 'BLOCKED_EXTERNAL', diagnosticCode: 'credential-not-configured',
        observedByUserId: actor.userId, observedAt: now,
      } });
    }
    await addEvent(tx, actor, 'CAPABILITIES_VERIFIED', now, {
      oldState: '-', newState: probes.map(probe => probe.capability).join(','), reason: 'Administrator requested capability verification',
      result: 'RECORDED', targetTenantId: options.tenantId,
    });
  });
  return capabilityStatuses(db, actor.firmId, options, now);
}
