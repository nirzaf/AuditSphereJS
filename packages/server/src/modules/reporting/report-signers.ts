// Who may sign audit reports, and whose certificates count (R23-D06, docs/parity D-P77).
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { firmAdministrator } from '../../platform/authorization.js';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { ReportSignatureError, issuedBy, readCertificate, signingCertificateProblem, weakKey } from '../../platform/report-signature-check.js';
import { confirmationContext } from '../../platform/identity-confirmation.js';
import { certificateValidity, distinguishedName, reportSigningSourceFromEnv, reportSigningStatus } from '../../platform/report-signing.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';

type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;

const file = z.string().trim().min(1).max(30_000);
const authorityInput = z.strictObject({ certificate: file, basis: z.enum(['LICENSED_IN_QATAR', 'ACCEPTED_BY_COUNSEL']), reference: z.string().trim().min(5).max(1000), secureHardware: z.literal(true) });
const signerInput = z.strictObject({ name: z.string().trim().min(2).max(200), registryNumber: z.string().trim().min(1).max(60), certificate: file.nullable() });
const confirmInput = z.strictObject({ compared: z.literal(true) });
const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new UiError(400, 'request.invalid', 'Review the entered values.');
  return parsed.data;
};
const refused = (message: string) => new UiError(400, 'report-signing.refused', message);
const read = (text: string) => { try { return readCertificate(text); } catch (error) { throw refused((error as ReportSignatureError).message); } };
const facts = (certificate: X509Certificate) => ({
  certificate: new Uint8Array(certificate.raw), thumbprintSha256: createHash('sha256').update(certificate.raw).digest('hex'),
  subject: distinguishedName(certificate.subject).slice(0, 1000), notAfter: certificateValidity(certificate).notAfter,
});

/**
 * How reports of this firm are signed. In live use a certificate is mandatory from the moment that the certificate of the
 * first Partner is confirmed. Until then the signed and stamped paper original is the legal copy. Outside live use the
 * signature image, or a test certificate in a file, stays possible.
 */
export async function reportSigningMethod(tx: Tx | Database, firmId: string, env: Record<string, string | undefined> = process.env): Promise<'CERTIFICATE' | 'PAPER_ORIGINAL' | 'FIRM_FILE' | 'IMAGE'> {
  if (await tx.reportSigner.findFirst({ where: { firmId, confirmedAt: { not: null }, certificate: { not: null } }, select: { id: true } })) return 'CERTIFICATE';
  const source = reportSigningSourceFromEnv(env), production = env.NODE_ENV === 'production';
  if (source.configured && !production) return 'FIRM_FILE';
  return production || source.required ? 'PAPER_ORIGINAL' : 'IMAGE';
}
export const currentSigner = (tx: Tx | Database, firmId: string, userId: string) => tx.reportSigner.findFirst({ where: { firmId, userId, confirmedAt: { not: null }, endedAt: null } });
export const acceptedAuthorities = async (tx: Tx | Database, firmId: string) =>
  (await tx.reportCertificateAuthority.findMany({ where: { firmId, endedAt: null }, select: { certificate: true } })).map(row => new X509Certificate(row.certificate));

/** What the completion page says about signing: how this firm signs, and whether this person can sign now. */
export async function firmReportSigningStatus(tx: Tx, firmId: string, userId: string, now = new Date()) {
  const method = await reportSigningMethod(tx, firmId);
  if (method === 'IMAGE' || method === 'FIRM_FILE') return { ...reportSigningStatus(reportSigningSourceFromEnv(), now), method };
  const signer = await currentSigner(tx, firmId, userId), certificate = method === 'CERTIFICATE';
  const problem = !signer || certificate && !signer.certificate
    ? `The Partner who signs records their name and registry number${certificate ? ' with their certificate' : ''} under Commercial settings, and another person confirms it.`
    : signer.notAfter && signer.notAfter < now ? 'Your signing certificate has expired. Record the new one under Commercial settings.'
      : !confirmationContext() ? 'Multi-factor confirmation is not set up, so no report can be signed. Ask your administrator.' : null;
  return {
    mode: certificate ? 'CERTIFICATE' as const : 'VISUAL' as const, method, required: true, ready: !problem,
    subject: signer?.subject ?? null, notAfter: signer?.notAfter?.toISOString() ?? null,
    message: problem ?? (certificate ? 'Download the report, sign it with your own certificate and a trusted timestamp, and upload the signed file.'
      : 'The firm\'s signing certificate is not live yet. The signed and stamped paper original is the legal copy.'),
  };
}

@Injectable()
export class ReportSignersService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  read(actor: Actor) {
    return this.database.$transaction(async tx => {
      const rights = await this.rights(actor, tx), { firmId } = actor;
      const person = { select: { displayName: true, email: true } } as const;
      const name = (value: { displayName: string | null; email: string } | null) => value && (value.displayName ?? value.email);
      const [authorities, signers, method] = await Promise.all([
        tx.reportCertificateAuthority.findMany({ where: { firmId, endedAt: null }, orderBy: [{ acceptedAt: 'desc' }, { id: 'desc' }], omit: { certificate: true }, include: { accepter: person } }),
        tx.reportSigner.findMany({ where: { firmId, endedAt: null }, orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }], omit: { certificate: true }, include: { confirmer: person } }),
        reportSigningMethod(tx, firmId),
      ]);
      return {
        method, mayAccept: rights.partner, mayRegister: rights.approver,
        authorities: authorities.map(a => ({ id: a.id, subject: a.subject, thumbprintSha256: a.thumbprintSha256, notAfter: a.notAfter.toISOString(), basis: a.basis, reference: a.reference, acceptedBy: name(a.accepter)!, acceptedAt: a.acceptedAt.toISOString() })),
        signers: signers.map(s => ({ id: s.id, name: s.name, registryNumber: s.registryNumber, subject: s.subject, thumbprintSha256: s.thumbprintSha256, notAfter: s.notAfter?.toISOString() ?? null, recordedAt: s.recordedAt.toISOString(),
          confirmedBy: name(s.confirmer), confirmedAt: s.confirmedAt?.toISOString() ?? null, own: s.userId === actor.userId,
          mayConfirm: !s.confirmedAt && s.userId !== actor.userId && (rights.partner || rights.administrator), mayEnd: s.userId === actor.userId || rights.partner || rights.administrator })),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** A firm-wide Partner accepts a certificate authority: licensed in Qatar, or accepted by the firm's legal counsel. */
  accept(actor: Actor, input: unknown) {
    const { certificate: text, basis, reference } = parse(authorityInput, input);
    const certificate = read(text), now = this.clock.now(), { notBefore, notAfter } = certificateValidity(certificate);
    if (!certificate.ca) throw refused('Choose the certificate of the authority that issues the certificates, not the certificate of a person.');
    if (now < notBefore || now > notAfter) throw refused('The certificate of this authority is not valid today.');
    const weak = weakKey(certificate);
    if (weak) throw refused(weak);
    return this.change(actor, async (tx, rights) => {
      if (!rights.partner) throw new UiError(403, 'scope.denied', 'Only a firm-wide Partner accepts a certificate provider.');
      const values = facts(certificate);
      const existing = await tx.reportCertificateAuthority.findFirst({ where: { firmId: actor.firmId, thumbprintSha256: values.thumbprintSha256, endedAt: null }, select: { id: true } });
      if (existing) throw refused('This certificate provider is already accepted.');
      const { id } = await tx.reportCertificateAuthority.create({ data: { id: randomUUID(), firmId: actor.firmId, ...values, basis, reference, acceptedBy: actor.userId, acceptedAt: now }, select: { id: true } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'REPORT_CERTIFICATE_AUTHORITY_ACCEPTED', detail: { firmId: actor.firmId, id, thumbprintSha256: values.thumbprintSha256, basis } });
      return { id };
    });
  }

  endAuthority(actor: Actor, id: string) {
    return this.change(actor, async (tx, rights) => {
      if (!rights.partner) throw new UiError(403, 'scope.denied', 'Only a firm-wide Partner accepts a certificate provider.');
      const { count } = await tx.reportCertificateAuthority.updateMany({ where: { id, firmId: actor.firmId, endedAt: null }, data: { endedBy: actor.userId, endedAt: this.clock.now() } });
      if (!count) throw new UiError(404, 'not.found');
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'REPORT_CERTIFICATE_AUTHORITY_ENDED', detail: { firmId: actor.firmId, id } });
      return { id };
    });
  }

  /** A Partner records their own name, registry number and certificate. It counts once another person has confirmed it. */
  register(actor: Actor, input: unknown) {
    const { name, registryNumber, certificate: text } = parse(signerInput, input), certificate = text === null ? null : read(text);
    return this.change(actor, async (tx, rights) => {
      if (!rights.approver) throw new UiError(403, 'scope.denied', 'Only a Partner signs audit reports.');
      const now = this.clock.now();
      if (certificate) {
        const problem = signingCertificateProblem(certificate, now);
        if (problem) throw refused(problem);
        if (!(await acceptedAuthorities(tx, actor.firmId)).some(authority => issuedBy(certificate, authority))) throw refused('The certificate is not from a certificate provider that the firm has accepted. A firm-wide Partner accepts the provider first.');
      } else if (await reportSigningMethod(tx, actor.firmId) === 'CERTIFICATE') throw refused('The firm signs reports with certificates. Choose your certificate file.');
      await tx.reportSigner.updateMany({ where: { firmId: actor.firmId, userId: actor.userId, confirmedAt: null, endedAt: null }, data: { endedBy: actor.userId, endedAt: now } });
      const { id } = await tx.reportSigner.create({ data: { id: randomUUID(), firmId: actor.firmId, userId: actor.userId, name, registryNumber, ...(certificate && facts(certificate)), recordedAt: now }, select: { id: true } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'REPORT_SIGNER_RECORDED', detail: { firmId: actor.firmId, id, certificate: Boolean(certificate) } });
      return { id };
    });
  }

  confirm(actor: Actor, id: string, input: unknown) {
    parse(confirmInput, input);
    return this.change(actor, async (tx, rights) => {
      const signer = await tx.reportSigner.findFirst({ where: { id, firmId: actor.firmId, endedAt: null, confirmedAt: null }, select: { userId: true, notAfter: true } });
      if (!signer) throw new UiError(404, 'not.found');
      if (signer.userId === actor.userId || !(rights.partner || rights.administrator)) throw new UiError(403, 'scope.denied', 'Another firm-wide Partner or an administrator confirms this.');
      const now = this.clock.now();
      if (signer.notAfter && signer.notAfter < now) throw refused('The certificate has expired.');
      await tx.reportSigner.updateMany({ where: { firmId: actor.firmId, userId: signer.userId, confirmedAt: { not: null }, endedAt: null }, data: { endedBy: actor.userId, endedAt: now } });
      await tx.reportSigner.update({ where: { id }, data: { confirmedBy: actor.userId, confirmedAt: now }, select: { id: true } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'REPORT_SIGNER_CONFIRMED', detail: { firmId: actor.firmId, id, userId: signer.userId } });
      return { id };
    });
  }

  endSigner(actor: Actor, id: string) {
    return this.change(actor, async (tx, rights) => {
      const signer = await tx.reportSigner.findFirst({ where: { id, firmId: actor.firmId, endedAt: null }, select: { userId: true } });
      if (!signer) throw new UiError(404, 'not.found');
      if (signer.userId !== actor.userId && !rights.partner && !rights.administrator) throw new UiError(403, 'scope.denied', 'Only the Partner, a firm-wide Partner or an administrator ends this.');
      await tx.reportSigner.update({ where: { id }, data: { endedBy: actor.userId, endedAt: this.clock.now() }, select: { id: true } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'REPORT_SIGNER_ENDED', detail: { firmId: actor.firmId, id, userId: signer.userId } });
      return { id };
    });
  }

  private change<T>(actor: Actor, work: (tx: Tx, rights: Awaited<ReturnType<ReportSignersService['rights']>>) => Promise<T>): Promise<T> {
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
      return work(tx, await this.rights(actor, tx));
    });
  }

  private async rights(actor: Actor, tx: Tx) {
    const now = this.clock.now();
    const [partner, approver, administrator] = [await firmPartnerAuthority(actor, true, now, tx), await firmPartnerAuthority(actor, false, now, tx), await firmAdministrator(actor, tx)];
    if (!approver && !administrator) throw new UiError(403, 'scope.denied', 'Partners and administrators manage the signing of reports.');
    return { partner, approver, administrator };
  }
}
