import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDetachedSignature, embedPdfSignature, pemReportSigningSource, reportCertificateEvidence, reportSigningDer as der,
  reportSigningSourceFromEnv, reportSigningStatus, resolveReportSigning, validateReportSigningCertificate, verifyReportSignature,
  type ReportSigningSource,
} from '../src/platform/report-signing.js';

const now = new Date('2026-12-18T10:00:00Z');
const rsa = (modulusLength = 2048) => generateKeyPairSync('rsa', { modulusLength });
const name = (common: string) => der.seq(
  der.set(der.seq(der.oid('2.5.4.6'), der.tlv(0x13, Buffer.from('QA')))),
  der.set(der.seq(der.oid('2.5.4.10'), der.tlv(0x0c, Buffer.from('Doha Audit Partners')))),
  der.set(der.seq(der.oid('2.5.4.3'), der.tlv(0x0c, Buffer.from(common)))),
);
/** A self-signed X.509 v3 certificate built from DER, with an optional KeyUsage BIT STRING (unused bits, first byte). */
function certificate(keys: { publicKey: KeyObject; privateKey: KeyObject }, options: { from?: string; to?: string; usage?: [number, number]; serial?: number; ec?: boolean } = {}) {
  const algorithm = der.seq(der.oid(options.ec ? '1.2.840.10045.4.3.2' : '1.2.840.113549.1.1.11'), ...(options.ec ? [] : [der.null()]));
  const extensions = options.usage
    ? [der.tlv(0xa3, der.seq(der.seq(der.oid('2.5.29.15'), Buffer.from([0x01, 0x01, 0xff]), der.octets(der.tlv(0x03, Buffer.from(options.usage))))))]
    : [];
  const tbs = der.seq(
    der.tlv(0xa0, der.int(2)), der.tlv(0x02, Buffer.from([0x00, 0x9a, options.serial ?? 0x17])), algorithm, name('Report Signing Partner'),
    der.seq(der.time(new Date(options.from ?? '2026-01-01T00:00:00Z')), der.time(new Date(options.to ?? '2027-12-31T23:59:59Z'))),
    name('Report Signing Partner'), keys.publicKey.export({ type: 'spki', format: 'der' }), ...extensions,
  );
  const signature = sign(options.ec ? 'sha256' : 'sha256', tbs, keys.privateKey);
  return new X509Certificate(der.seq(tbs, algorithm, der.tlv(0x03, Buffer.concat([Buffer.from([0]), signature]))));
}
const source = (overrides: Partial<ReportSigningSource>): ReportSigningSource => ({ required: false, configured: true, load: () => { throw new Error('unused'); }, ...overrides });

test('[AC-30] ADR-0016: no source, or an optional unconfigured one, keeps the visual signature; a required one with no paths fails closed', () => {
  assert.deepEqual(resolveReportSigning(null, now), { ok: true, credential: null });
  const optional = reportSigningSourceFromEnv({});
  assert.deepEqual([optional.required, optional.configured], [false, false]);
  assert.deepEqual(resolveReportSigning(optional, now), { ok: true, credential: null });
  assert.deepEqual(reportSigningStatus(optional, now), { mode: 'VISUAL', required: false, ready: true, subject: null, notAfter: null,
    message: 'No report-signing certificate is configured. The signed report carries the Partner\'s signature image and firm seal only; it is not tamper-evident.' });
  const required = reportSigningSourceFromEnv({ REPORT_SIGNING_REQUIRED: 'true' });
  const refused = resolveReportSigning(required, now);
  assert.equal(refused.ok, false);
  assert.match(!refused.ok ? refused.message : '', /^Certificate signing is required, but no report-signing certificate is configured/);
  assert.deepEqual({ ...reportSigningStatus(required, now), message: '' }, { mode: 'CERTIFICATE', required: true, ready: false, subject: null, notAfter: null, message: '' });
});

test('[AC-30] ADR-0016: any configured certificate that cannot be used fails closed with the reason, never an image signature', () => {
  const directory = mkdtempSync(join(tmpdir(), 'report-signing-'));
  const keys = rsa();
  const certificatePath = join(directory, 'signing.crt'), keyPath = join(directory, 'signing.key'), otherKey = join(directory, 'other.key');
  writeFileSync(certificatePath, certificate(keys).toString());
  writeFileSync(keyPath, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  writeFileSync(otherKey, rsa().privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const loadFailure = /^The configured report-signing certificate could not be loaded/;
  for (const options of [
    { certificatePath: 'signing.crt', privateKeyPath: keyPath }, // relative path
    { certificatePath, privateKeyPath: '' }, // only one path configured
    { certificatePath, privateKeyPath: join(directory, 'missing.key') },
    { certificatePath, privateKeyPath: otherKey }, // key does not belong to the certificate
    { certificatePath: keyPath, privateKeyPath: keyPath }, // not a certificate
  ]) {
    for (const required of [false, true]) {
      const resolved = resolveReportSigning(pemReportSigningSource({ ...options, required }), now);
      assert.equal(resolved.ok, false, JSON.stringify(options));
      assert.match(!resolved.ok ? resolved.message : '', loadFailure);
      assert.deepEqual([reportSigningStatus(pemReportSigningSource({ ...options, required }), now).mode, reportSigningStatus(pemReportSigningSource({ ...options, required }), now).ready], ['CERTIFICATE', false]);
    }
  }
  const usable = pemReportSigningSource({ certificatePath, privateKeyPath: keyPath, required: false });
  const resolved = resolveReportSigning(usable, now);
  assert.equal(resolved.ok && resolved.credential !== null, true);
  const status = reportSigningStatus(usable, now);
  assert.deepEqual([status.mode, status.required, status.ready, status.subject, status.notAfter],
    ['CERTIFICATE', false, true, 'CN=Report Signing Partner, O=Doha Audit Partners, C=QA', '2027-12-31T23:59:59.000Z']);
  assert.match(status.message, /^The signed report is certificate-signed/);
  assert.equal(JSON.stringify(status).includes(directory), false, 'no file location is shown');

  const reason = (credential: { certificate: X509Certificate; privateKey: KeyObject | null }) => validateReportSigningCertificate(credential, now);
  assert.equal(reason({ certificate: certificate(keys), privateKey: keys.privateKey }), null);
  assert.equal(reason({ certificate: certificate(keys), privateKey: null }), 'The report-signing certificate has no private key and cannot sign.');
  assert.equal(reason({ certificate: certificate(keys, { from: '2020-01-01T00:00:00Z', to: '2021-01-01T00:00:00Z' }), privateKey: keys.privateKey }),
    'The report-signing certificate is not valid today (valid 2020-01-01 to 2021-01-01). Renew it before signing.');
  assert.match(reason({ certificate: certificate(keys, { from: '2027-01-01T00:00:00Z' }), privateKey: keys.privateKey }) ?? '', /not valid today \(valid 2027-01-01 to 2027-12-31\)/);
  const small = rsa(1024);
  assert.equal(reason({ certificate: certificate(small), privateKey: small.privateKey }), 'The report-signing certificate must hold an RSA key of at least 2048 bits.');
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  assert.equal(reason({ certificate: certificate(ec, { ec: true }), privateKey: ec.privateKey }), 'The report-signing certificate must hold an RSA key of at least 2048 bits.');
  assert.equal(reason({ certificate: certificate(keys, { usage: [2, 0x04] }), privateKey: keys.privateKey }), 'The report-signing certificate is not issued for digital signatures.');
  assert.equal(reason({ certificate: certificate(keys, { usage: [7, 0x80] }), privateKey: keys.privateKey }), null);
  assert.equal(reason({ certificate: certificate(keys, { usage: [6, 0x40] }), privateKey: keys.privateKey }), null);

  // A source whose own validation fails is refused with that reason.
  const expired = { certificate: certificate(keys, { to: '2026-06-30T00:00:00Z' }), privateKey: keys.privateKey };
  const stale = resolveReportSigning(source({ required: true, load: () => expired }), now);
  assert.deepEqual(stale, { ok: false, message: 'The report-signing certificate is not valid today (valid 2026-01-01 to 2026-06-30). Renew it before signing.' });
});

test('[AC-30] a certificate-signed PDF verifies only while every byte is unchanged, and names its signer', () => {
  const keys = rsa();
  const credential = { certificate: certificate(keys, { usage: [7, 0x80] }), privateKey: keys.privateKey };
  const evidence = reportCertificateEvidence(credential.certificate);
  assert.equal(evidence.thumbprintSha256, createHash('sha256').update(credential.certificate.raw).digest('hex'));
  assert.equal(evidence.serialNumber, '009A17');
  assert.equal(evidence.subject, 'CN=Report Signing Partner, O=Doha Audit Partners, C=QA');
  const prepared = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached '
    + '/ByteRange [0 0 0 0]                                  /Contents <' + '0'.repeat(8192) + '> >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1');
  const signed = embedPdfSignature(prepared, credential, now);
  assert.equal(signed.length, prepared.length, 'signing fills the placeholders in place');
  const valid = verifyReportSignature(signed);
  assert.deepEqual(valid, { state: 'VALID', subject: evidence.subject, thumbprintSha256: evidence.thumbprintSha256, message: 'The document is unchanged since it was certificate-signed.' });

  const changed = Buffer.from(signed);
  changed[changed.indexOf('Catalog') + 1] ^= 0x01;
  assert.deepEqual(verifyReportSignature(changed), { state: 'ALTERED', subject: null, thumbprintSha256: null, message: 'The signature does not match the document: it was changed after signing.' });
  const appended = Buffer.concat([signed, Buffer.from('3 0 obj\n<< >>\nendobj\n', 'latin1')]);
  assert.equal(verifyReportSignature(appended).state, 'ALTERED');
  assert.match(verifyReportSignature(appended).message, /does not cover the whole file/);
  const twice = Buffer.concat([signed, Buffer.from('/ByteRange [0 1 2 3]', 'latin1')]);
  assert.match(verifyReportSignature(twice).message, /more than one signature dictionary/);
  assert.deepEqual(verifyReportSignature(Buffer.from('%PDF-1.7\n%%EOF\n')), { state: 'NOT_CERTIFICATE_SIGNED', subject: null, thumbprintSha256: null, message: 'The PDF carries no certificate signature.' });
  assert.equal(verifyReportSignature(Buffer.from('not a pdf at all')).state, 'UNREADABLE');

  // A malformed container is unreadable; a well-formed one that does not verify is altered.
  const at = signed.indexOf('/Contents <') + '/Contents <'.length;
  const bad = Buffer.from(signed); bad.write('zz', at, 'latin1');
  assert.deepEqual(verifyReportSignature(bad), { state: 'UNREADABLE', subject: null, thumbprintSha256: null, message: 'The signature container is malformed.' });
  const notDer = Buffer.from(signed); notDer.write('31', at, 'latin1');
  assert.equal(verifyReportSignature(notDer).state, 'UNREADABLE');
  const empty = Buffer.from(signed); empty.write('3000'.padEnd(8192, '0'), at, 'latin1');
  assert.equal(verifyReportSignature(empty).state, 'ALTERED');
  // A signature by another key over the same bytes does not verify against the embedded certificate.
  const forged = Buffer.from(signed);
  const other = rsa();
  const ranges = /\/ByteRange \[0 (\d+) (\d+) (\d+)\]/.exec(signed.toString('latin1'))!.slice(1).map(Number);
  const content = Buffer.concat([signed.subarray(0, ranges[0]), signed.subarray(ranges[1])]);
  const foreign = createDetachedSignature(content, { certificate: credential.certificate, privateKey: other.privateKey }, now).toString('hex');
  forged.write(foreign.padEnd(8192, '0'), at, 'latin1');
  assert.equal(verifyReportSignature(forged).state, 'ALTERED');
  // The placeholder must hold the signature; a too-small one is refused rather than truncated.
  assert.throws(() => embedPdfSignature(Buffer.from(prepared.toString('latin1').replace('0'.repeat(8192), '0'.repeat(64)), 'latin1'), credential, now), /too small/);
  assert.throws(() => embedPdfSignature(Buffer.from('%PDF-1.7\n%%EOF\n'), credential, now), /exactly one signature byte-range placeholder/);
});
