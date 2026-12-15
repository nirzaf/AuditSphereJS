import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { isRenderablePng, readPngSize } from '../../platform/png.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { lockFirm } from './proposals-ui.js';

/**
 * Partner signature specimens and the official firm seal (source AuditDeliverableService.RegisterSignatureAsync and
 * RegisterFirmSealAsync). Generated engagement letters and reports place these validated PNG images as the visible
 * signature and seal. A Partner's new specimen retires the current one; a new seal image becomes the next firm version.
 */
export const MAX_SIGNATURE_BYTES = 512 * 1024;

const usableSize = (png: Uint8Array) => {
  const size = readPngSize(png);
  if (!size || size.width < 50 || size.width > 2000 || size.height < 20 || size.height > 1000 || !isRenderablePng(png)) return null;
  return size;
};
const sha256 = (png: Uint8Array) => createHash('sha256').update(png).digest('hex');
const denied = () => new UiError(403, 'scope.denied', 'Access denied.');

/** Source RegisterSignatureAsync: the file is checked first, then the Partner, then the current specimen is retired. */
export async function registerSignature(actor: StaffSessionActor, png: Uint8Array): Promise<{ value: string }> {
  if (png.length === 0 || png.length > MAX_SIGNATURE_BYTES) throw new UiError(400, 'audit-planning.invalid', 'Upload a PNG signature of at most 512 KB.');
  const size = usableSize(png);
  if (!size) throw new UiError(400, 'audit-planning.invalid', 'The file is not a PNG image of a usable signature size.');
  if (!await firmPartnerAuthority(actor, false)) throw denied();
  const content = Buffer.from(png);
  const id = await db.$transaction(async tx => {
    // Serializing on the firm keeps "one current specimen per Partner" a retire-then-insert, not a unique-index race.
    if (!await lockFirm(tx, actor.firmId)) throw denied();
    if (!await firmPartnerAuthority(actor, false, new Date(), tx)) throw denied();
    const now = new Date();
    await tx.signatureSpecimen.updateMany({ where: { firmId: actor.firmId, userId: actor.userId, revokedAt: null }, data: { revokedAt: now } });
    const created = await tx.signatureSpecimen.create({ data: {
      id: randomUUID(), firmId: actor.firmId, userId: actor.userId, pngContent: content, sha256: sha256(content),
      widthPixels: size.width, heightPixels: size.height, registeredAt: now,
    }, select: { id: true } });
    return created.id;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  return { value: id };
}

/** Source RegisterFirmSealAsync: a firm-wide Partner first, then the file; the same image as the latest seal is that seal. */
export async function registerFirmSeal(actor: StaffSessionActor, png: Uint8Array): Promise<{ value: string }> {
  if (!await firmPartnerAuthority(actor, true)) throw denied();
  if (png.length < 1 || png.length > MAX_SIGNATURE_BYTES || !usableSize(png)) {
    throw new UiError(400, 'audit-planning.invalid', 'Upload the approved firm seal as a usable PNG of at most 512 KB.');
  }
  const content = Buffer.from(png);
  const digest = sha256(content);
  const id = await db.$transaction(async tx => {
    if (!await lockFirm(tx, actor.firmId)) throw new UiError(400, 'gate.blocked', 'Firm safety state is unavailable.');
    if (!await firmPartnerAuthority(actor, true, new Date(), tx)) throw denied();
    const prior = await tx.firmSealSpecimen.findFirst({ where: { firmId: actor.firmId }, orderBy: { version: 'desc' }, select: { id: true, version: true, sha256: true } });
    if (prior?.sha256 === digest) return prior.id;
    const created = await tx.firmSealSpecimen.create({ data: {
      id: randomUUID(), firmId: actor.firmId, version: (prior?.version ?? 0n) + 1n, pngContent: content, sha256: digest,
      registeredByUserId: actor.userId, registeredAt: new Date(),
    }, select: { id: true } });
    return created.id;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  return { value: id };
}

/** The current specimen of a Partner and the latest firm seal, as later document generation reads them. */
export async function currentSignatureSpecimen(firmId: string, userId: string, client: Prisma.TransactionClient | typeof db = db) {
  return client.signatureSpecimen.findFirst({ where: { firmId, userId, revokedAt: null }, orderBy: { registeredAt: 'desc' } });
}
export async function latestFirmSeal(firmId: string, client: Prisma.TransactionClient | typeof db = db) {
  return client.firmSealSpecimen.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });
}
