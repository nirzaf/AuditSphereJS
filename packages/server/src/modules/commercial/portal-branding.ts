import { UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import { resolvePortalSession } from '../../platform/portal-auth.js';
import { UiError } from '../../platform/ui-errors.js';

const denied = () => new UiError(403, 'scope.denied', 'Portal branding unavailable.');
const stale = () => new UiError(409, 'revision.stale', 'Firm branding changed. Refresh the portal.');
const defaultBranding = { profileId: null, version: '0', legalName: 'AuditSphere',
  accentColorHex: '#2B6CB0', hasLogo: false, logoSha256Hex: null } as const;

async function brandingIdentity(token: string) {
  const { sessionId, identity } = await resolvePortalSession(token).catch((error: unknown) => {
    if (error instanceof UnauthorizedException) throw new UiError(401, 'session.unavailable', 'Sign in again.');
    throw error;
  });
  // Unlike the source's firm-bound user record, a JS portal identity can span firms.
  // Membership gives a read-only firm identity, not permission to use an engagement or make a payment.
  const firms = await db.portalMembership.groupBy({
    by: ['firmId'], where: { portalUserId: identity.id, revokedAt: null },
    orderBy: { firmId: 'asc' }, take: 2,
  });
  if (firms.length !== 1) throw denied();
  return { sessionId, portalUserId: identity.id, firmId: firms[0].firmId };
}

const logoPair = (bytes: Uint8Array | null, hash: string | null) =>
  bytes === null ? hash === null : bytes.length >= 1 && bytes.length <= 131_072 && hash !== null && /^[a-f0-9]{64}$/.test(hash);

const orderBy = [{ version: 'desc' as const }, { id: 'desc' as const }];
const identityFields = { id: true, version: true } as const;

async function recheck(token: string, observed: Awaited<ReturnType<typeof brandingIdentity>>, profile: { id: string; version: bigint } | null) {
  const current = await brandingIdentity(token);
  if (current.sessionId !== observed.sessionId || current.portalUserId !== observed.portalUserId || current.firmId !== observed.firmId)
    throw denied();
  const latest = await db.firmCommercialProfile.findFirst({ where: { firmId: current.firmId }, orderBy, select: identityFields });
  if (latest?.id !== profile?.id || latest?.version !== profile?.version) throw stale();
}

export async function readPortalBranding(token: string) {
  const identity = await brandingIdentity(token);
  const profile = await db.firmCommercialProfile.findFirst({ where: { firmId: identity.firmId }, orderBy, select: {
    ...identityFields, legalName: true, accentColorHex: true, logoPngBytes: true, logoSha256Hex: true,
  } });
  if (profile && (!/^#[a-fA-F0-9]{6}$/.test(profile.accentColorHex) || !logoPair(profile.logoPngBytes, profile.logoSha256Hex)))
    throw new UiError(400, 'gate.blocked', 'The firm branding record cannot be verified.');
  await recheck(token, identity, profile);
  return profile ? { profileId: profile.id, version: profile.version.toString(), legalName: profile.legalName,
    accentColorHex: profile.accentColorHex, hasLogo: profile.logoPngBytes !== null, logoSha256Hex: profile.logoSha256Hex } : defaultBranding;
}

export async function readPortalBrandingLogo(token: string, profileId: string) {
  const id = profileId.toLowerCase();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new UiError(404, 'not.found');
  const identity = await brandingIdentity(token);
  if (id === '00000000-0000-0000-0000-000000000000') throw denied();
  // Compare with the latest profile of this firm only; foreign and unknown IDs are indistinguishable.
  const current = await db.firmCommercialProfile.findFirst({ where: { firmId: identity.firmId }, orderBy, select: {
    ...identityFields, logoPngBytes: true, logoSha256Hex: true,
  } });
  if (!current || current.id !== id || current.logoPngBytes === null || current.logoSha256Hex === null) throw stale();
  if (!logoPair(current.logoPngBytes, current.logoSha256Hex) ||
      createHash('sha256').update(current.logoPngBytes).digest('hex') !== current.logoSha256Hex)
    throw new UiError(400, 'gate.blocked', 'The firm logo cannot be verified.');
  await recheck(token, identity, current);
  return { bytes: Buffer.from(current.logoPngBytes), digest: current.logoSha256Hex };
}
