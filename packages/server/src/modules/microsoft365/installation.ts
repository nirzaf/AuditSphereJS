import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { approvedSetupIdentity, type InstallationOptions } from '../../platform/setup-identity.js';

/**
 * Initial installation (source Microsoft365InstallationService and Microsoft365OnboardingService.ClaimAsync and
 * CompleteInitialAdministratorBootstrapAsync, docs/parity C03 and D-P55). The host supplies the authenticated immutable
 * Microsoft identity and the deployment's approval; no caller-selected firm or role is accepted. The bootstrap proof is
 * checked against its configured digest and never stored. Binding creates the firm-wide administrator once; it calls
 * no Microsoft API and assigns no Microsoft Entra role.
 */
export type InstallationIdentity = { tenantId: string; objectId: string; email: string; displayName: string };
export type InstallationStatus = { bound: boolean; canBootstrap: boolean };
export type InstallationRefusal = { code: string; message: string };
type Result<T> = { ok: true; value: T } | { ok: false; refusal: InstallationRefusal };

const SETUP_WINDOW_MS = 30 * 60 * 1000;
export const SCOPE_DENIED: InstallationRefusal = { code: 'scope.denied', message: 'Initial installation setup is not available to this identity.' };
const CLOSED: InstallationRefusal = { code: 'protected-state.denied', message: 'Initial administrator setup is already closed. Sign in again or contact an existing administrator.' };
const INVALID: InstallationRefusal = { code: 'm365.bootstrap.invalid', message: 'Review the approved identity and provide the installation proof.' };
const CONSUMED: InstallationRefusal = { code: 'm365.setup.consumed', message: 'Initial setup has already been claimed; resume requires the bound Microsoft identity.' };
const PROOF_DENIED: InstallationRefusal = { code: 'm365.setup.denied', message: 'The setup proof is invalid or expired.' };
const EXPIRED: InstallationRefusal = { code: 'm365.setup.expired', message: 'The setup authorization expired; issue a new bootstrap proof.' };
const CONTACT: InstallationRefusal = { code: 'm365.bootstrap.invalid', message: 'A valid administrator contact is required.' };
const IDENTITY_CONFLICT: InstallationRefusal = { code: 'm365.bootstrap.identity-conflict', message: 'The administrator email is already bound to another immutable identity.' };
const IDENTITY_UNUSABLE: InstallationRefusal = { code: 'm365.bootstrap.identity', message: 'The approved identity cannot be used as the initial staff administrator.' };

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const validProof = (proof: string, configuredHash: string) =>
  proof.trim().length > 0 && timingSafeEqual(Buffer.from(sha256(Buffer.from(proof, 'utf8')), 'hex'), Buffer.from(configuredHash, 'hex'));

class Refused extends Error { constructor(readonly refusal: InstallationRefusal) { super(refusal.code); } }
type Client = Prisma.TransactionClient | typeof db;

/** Source StatusAsync: bound means this identity already belongs to the firm; setup closes once any administrator exists. */
export async function installationStatus(options: InstallationOptions | null, tenantId: string, objectId: string, client: Client = db): Promise<Result<InstallationStatus>> {
  if (!approvedSetupIdentity(options, tenantId, objectId)) return { ok: false, refusal: SCOPE_DENIED };
  const user = await client.user.findUnique({
    where: { tenantId_entraObjectId: { tenantId: tenantId.toLowerCase(), entraObjectId: objectId.toLowerCase() } },
    select: { id: true },
  });
  const grants = user ? await client.roleGrant.findMany({ where: { userId: user.id, firmId: { not: null } }, select: { firmId: true } }) : [];
  // A single local user stands for one Microsoft identity, so an identity already serving another firm is refused.
  if (grants.some(grant => grant.firmId !== options.firmId)) return { ok: false, refusal: SCOPE_DENIED };
  const bound = grants.length > 0;
  const [administrators, bootstraps] = await Promise.all([
    client.roleGrant.count({ where: { firmId: options.firmId, clientId: null, engagementId: null, user: { role: 'ADMIN' } } }),
    client.m365AdministratorBootstrap.count({ where: { firmId: options.firmId } }),
  ]);
  return { ok: true, value: { bound, canBootstrap: !bound && administrators === 0 && bootstraps === 0 } };
}

/**
 * Source BootstrapAsync: claims the installation's setup session with the proof, then binds the approved identity as
 * the firm-wide administrator in the same transaction. An expired claim is recorded as expired and stays closed.
 */
export async function bootstrapInstallation(
  options: InstallationOptions | null,
  identity: InstallationIdentity,
  proof: string,
  reviewed: boolean,
  now = new Date(),
): Promise<Result<{ userId: string }>> {
  const status = await installationStatus(options, identity.tenantId, identity.objectId);
  if (!status.ok) return status;
  if (!status.value.canBootstrap) return { ok: false, refusal: CLOSED };
  const email = identity.email.trim(), displayName = identity.displayName.trim();
  if (!reviewed || proof.trim().length === 0 || proof.length > 4096 || email.length === 0 || email.length > 320
    || displayName.length === 0 || displayName.length > 200) return { ok: false, refusal: INVALID };
  const approved = options!;
  const tenantId = identity.tenantId.toLowerCase(), objectId = identity.objectId.toLowerCase();

  try {
    return await db.$transaction(async (tx): Promise<Result<{ userId: string }>> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`auditsphere.m365.setup:${approved.firmId}`}, 0))`;
      const current = await installationStatus(approved, tenantId, objectId, tx);
      if (!current.ok) throw new Refused(current.refusal);
      if (!current.value.canBootstrap) throw new Refused(CLOSED);

      // Claim (source ClaimAsync without a resuming administrator).
      const existing = await tx.m365SetupSession.findUnique({
        where: { firmId_installationId: { firmId: approved.firmId, installationId: approved.installationId } },
      });
      if (existing && (existing.state === 'ACTIVE' || existing.consumedAt !== null || existing.claimedByUserId !== null)) throw new Refused(CONSUMED);
      if (!validProof(proof, approved.proofHash)) throw new Refused(PROOF_DENIED);
      if (existing && existing.expiresAt <= now) {
        await tx.m365SetupSession.update({ where: { id: existing.id }, data: { state: 'EXPIRED' } });
        return { ok: false, refusal: EXPIRED };
      }
      const capabilityHash = sha256(randomBytes(32).toString('base64'));
      await tx.firm.upsert({ where: { id: approved.firmId }, create: { id: approved.firmId, name: approved.firmName }, update: {} });
      const session = existing
        ? await tx.m365SetupSession.update({ where: { id: existing.id }, data: { capabilityHash, revision: { increment: 1 } } })
        : await tx.m365SetupSession.create({ data: {
          id: randomUUID(), firmId: approved.firmId, installationId: approved.installationId, bootstrapProofHash: approved.proofHash,
          capabilityHash, state: 'CLAIMED', claimedAt: now, expiresAt: new Date(now.getTime() + SETUP_WINDOW_MS),
        } });
      // As in the source, each new setup session carries the firm's setup draft (D-P56).
      if (!existing) await tx.m365SetupDraft.create({ data: {
        id: randomUUID(), firmId: approved.firmId, setupSessionId: session.id, createdAt: now, updatedAt: now,
      } });

      // Bind (source CompleteInitialAdministratorBootstrapAsync).
      if (!email.includes('@') || /\s/.test(email)) throw new Refused(CONTACT);
      let user = await tx.user.findUnique({
        where: { tenantId_entraObjectId: { tenantId, entraObjectId: objectId } },
        select: { id: true, active: true, role: true },
      });
      const preexisting = user !== null;
      if (!user) {
        const sameContact = await tx.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
        if (sameContact) throw new Refused(IDENTITY_CONFLICT);
        user = await tx.user.create({
          data: { email, displayName, role: 'ADMIN', tenantId, entraObjectId: objectId },
          select: { id: true, active: true, role: true },
        });
      }
      // The local role is a ceiling (D-P10): only an operational administrator identity can hold this grant.
      if (!user.active || user.role !== 'ADMIN') throw new Refused(IDENTITY_UNUSABLE);
      const grant = await tx.roleGrant.create({ data: {
        userId: user.id, capability: 'ENGAGEMENT_READ', firmId: approved.firmId, grantedBy: user.id,
        reason: 'Initial administrator bound from the deployment-approved Microsoft identity',
      } });
      // As the source advances the session epoch, a bound identity must sign in afresh.
      if (preexisting) await tx.identitySessionRevocation.create({ data: { userId: user.id, revokedBefore: now } });
      await tx.m365AdministratorBootstrap.create({ data: {
        id: randomUUID(), firmId: approved.firmId, setupSessionId: session.id, userId: user.id, roleGrantId: grant.id,
        tenantId, objectId, recordedAt: now,
      } });
      await tx.m365SetupSession.update({
        where: { id: session.id }, data: { claimedByUserId: user.id, consumedAt: now, revision: { increment: 1 } },
      });
      return { ok: true, value: { userId: user.id } };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, refusal: error.refusal };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = JSON.stringify(error.meta ?? {});
      return { ok: false, refusal: target.includes('email') ? IDENTITY_CONFLICT : CLOSED };
    }
    throw error;
  }
}
