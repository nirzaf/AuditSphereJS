// The terms a client contact accepts before they use the portal (docs/parity D-P85).
import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmCommercialAuthority } from '../../platform/ui-scope.js';

type Client = Prisma.TransactionClient | Database;
export type PortalTerms = { version: string; sha: string; text: string };

const MOST_BYTES = 32_768, FEWEST_BYTES = 100;
const digest = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const printable = (text: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\p{Cs}/u.test(text);
const label = (row: { version: number }) => `terms-${row.version}`;
const latest = (client: Client, firmId: string) => client.portalTermsRevision.findFirst({ where: { firmId }, orderBy: { version: 'desc' } });

/** Terms that an operator put into the server settings of an earlier installation. */
function serverTerms(): PortalTerms | null {
  const { NATIVE_PORTAL_TERMS_VERSION: version, NATIVE_PORTAL_TERMS_SHA256: sha, NATIVE_PORTAL_TERMS_TEXT: text } = process.env;
  if (!version || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(version) || !sha || !text?.trim() || Buffer.byteLength(text, 'utf8') > MOST_BYTES ||
      !printable(text) || digest(text) !== sha) return null;
  return { version, sha, text };
}

/** The text that new acceptances are for: the newest one a Partner approved, or that of the server while there is none. */
export async function currentPortalTerms(client: Client, firmId: string): Promise<PortalTerms | null> {
  const row = await latest(client, firmId);
  return row ? { version: label(row), sha: row.sha256, text: row.text } : serverTerms();
}

/** Every text an acceptance can still rest on. A newer text does not undo what a contact accepted for an engagement. */
export async function portalTermsInUse(client: Client, firmId: string): Promise<PortalTerms[]> {
  const rows = await client.portalTermsRevision.findMany({ where: { firmId }, orderBy: { version: 'desc' } });
  const server = serverTerms();
  return [...rows.map(row => ({ version: label(row), sha: row.sha256, text: row.text })), ...(server ? [server] : [])];
}

/** Whether a stored acceptance names a text the firm really approved. */
export async function portalTermsKnown(client: Client, firmId: string, proof: { termsDigest: string; termsVersion: string }) {
  return (await portalTermsInUse(client, firmId)).some(terms => terms.sha === proof.termsDigest && terms.version === proof.termsVersion);
}

const approval = z.strictObject({ version: z.number().int().nonnegative(), text: z.string().max(MOST_BYTES), reason: z.string().trim().min(5).max(1000), approved: z.literal(true) });

/** A starting point in plain words. The Partner reads, changes and approves it. */
export const recommendedPortalTerms = (firmName: string) => `Terms of use for the client portal of ${firmName}

1. What the portal is for
You and our team use this portal to exchange documents and answers for your engagement. It adds to the engagement letter. If the two differ, the engagement letter counts.

2. Your login is personal
Keep your password and your sign-in codes to yourself. Tell us at once if somebody else may know them, or if you no longer work for the company. Colleagues who need access get a login of their own.

3. What you give us
Please upload only documents that you may share with us, and tell us what you know to be true and complete. Documents and answers become part of our working file. We cannot delete them while the law and our professional rules require us to keep that file.

4. What you approve
When you approve a journal or the financial statements here, or confirm that you received a document, you do so for the company and confirm that you are allowed to. This does not replace a signature where one is required.

5. Who sees it
Our team for this engagement sees what you give us. Others see it only where the law or our professional rules require it, for example a quality reviewer or a regulator. The engagement letter says where the information is kept.

6. Your personal data
We record your name, your e-mail address, when you signed in and what you did here. We need this to run the portal and to document our work. Ask your contact at our firm if you want to know more or have something corrected.

7. When the portal is not available
We may have to interrupt the portal for maintenance. If a deadline is near, please contact our team directly.`;

@Injectable()
export class PortalTermsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  read(actor: StaffSessionActor) {
    return this.database.$transaction(async tx => {
      await this.partner(actor, tx);
      const { firmId } = actor;
      const [rows, profile, firm] = await Promise.all([
        tx.portalTermsRevision.findMany({ where: { firmId }, orderBy: { version: 'desc' }, take: 100, include: { approver: { select: { displayName: true, email: true } } } }),
        tx.firmCommercialProfile.findFirst({ where: { firmId }, orderBy: { version: 'desc' }, select: { legalName: true } }),
        tx.firm.findUniqueOrThrow({ where: { id: firmId }, select: { name: true } }),
      ]);
      const [current] = rows;
      return {
        version: current?.version ?? 0, text: current?.text ?? serverTerms()?.text ?? null, fromServer: !current && serverTerms() !== null,
        recommended: recommendedPortalTerms(profile?.legalName.trim() || firm.name),
        history: rows.map(row => ({ version: row.version, reason: row.reason, approvedBy: row.approver.displayName ?? row.approver.email, approvedAt: row.approvedAt.toISOString() })),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  approve(actor: StaffSessionActor, input: unknown) {
    const parsed = approval.safeParse(input);
    if (!parsed.success) throw new UiError(400, 'request.invalid', 'Enter the terms and a reason.');
    const { version, reason } = parsed.data, { firmId } = actor;
    const text = parsed.data.text.replace(/\r\n?/g, '\n').trim(), bytes = Buffer.byteLength(text, 'utf8');
    if (bytes < FEWEST_BYTES || bytes > MOST_BYTES || !printable(text)) throw new UiError(400, 'portal-terms.invalid', 'The terms need at least 100 characters and at most 32 KB of plain text.');
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
      await this.partner(actor, tx);
      const current = await latest(tx, firmId);
      if ((current?.version ?? 0) !== version) throw new UiError(409, 'revision.stale', 'The terms changed. Review them again.');
      if (current?.text === text) throw new UiError(400, 'portal-terms.unchanged', 'These terms are approved already.');
      const created = await tx.portalTermsRevision.create({ data: { id: randomUUID(), firmId, version: version + 1, text, sha256: digest(text), reason, approvedBy: actor.userId, approvedAt: this.clock.now() } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'PORTAL_TERMS_APPROVED', detail: { firmId, version: created.version, sha256: created.sha256 } });
      return { version: created.version };
    });
  }

  private async partner(actor: StaffSessionActor, tx: Prisma.TransactionClient) {
    if (!await firmCommercialAuthority(actor, this.clock.now(), tx)) throw new UiError(403, 'scope.denied', 'Only a firm-wide Partner approves the portal terms.');
  }
}
