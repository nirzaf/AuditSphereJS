import { constants, createHash, createPrivateKey, sign as cryptoSign, verify as cryptoVerify, X509Certificate, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/**
 * Report certificate signing (source ADR-0016: ReportCertificateSigning, PemReportSigningCredentialSource and
 * ReportSignatureVerifier). When the firm configures a PEM certificate and private key, the final report is
 * certificate-signed. No source, or an optional source with no paths, keeps the visual signature only. A required source
 * with no paths, or any configured certificate that cannot be used, fails closed: signing never silently downgrades to an
 * image. The verifier proves the bytes are unchanged since signing and names the signer; it does not judge trust.
 * Nothing here contacts an outside service, and no key material or file location is ever returned.
 */

export const MINIMUM_RSA_KEY_BITS = 2048;

export type ReportSigningCredential = { certificate: X509Certificate; privateKey: KeyObject };

/** Source IReportSigningCredentialSource. */
export interface ReportSigningSource {
  /** When true, a final report cannot be issued without a certificate signature. */
  readonly required: boolean;
  /** True when a certificate location is configured. A configured certificate that cannot be used blocks signing. */
  readonly configured: boolean;
  /** Loads the certificate with its private key. Throws when it cannot be loaded. */
  load(): ReportSigningCredential;
}

export type ReportSigningOptions = { certificatePath: string; privateKeyPath: string; required: boolean };

/** Source PemReportSigningCredentialSource: a PEM certificate and its PEM private key at absolute paths. */
export function pemReportSigningSource(options: ReportSigningOptions): ReportSigningSource {
  return {
    required: options.required,
    configured: options.certificatePath.trim() !== '' || options.privateKeyPath.trim() !== '',
    load() {
      const { certificatePath, privateKeyPath } = options;
      if (!isAbsolute(certificatePath) || !isAbsolute(privateKeyPath) || !existsSync(certificatePath) || !existsSync(privateKeyPath))
        throw new ReportSigningLoadError('Report signing requires a certificate file and a private key file at absolute paths.');
      let certificate: X509Certificate;
      let privateKey: KeyObject;
      try {
        certificate = new X509Certificate(readFileSync(certificatePath));
        privateKey = createPrivateKey(readFileSync(privateKeyPath));
      } catch {
        throw new ReportSigningLoadError('The report-signing certificate or private key could not be read.');
      }
      // CreateFromPemFile refuses a private key that does not belong to the certificate.
      if (!certificate.checkPrivateKey(privateKey)) throw new ReportSigningLoadError('The private key does not match the report-signing certificate.');
      return { certificate, privateKey };
    },
  };
}

/** Source settings ReportSigning:CertificatePath, ReportSigning:PrivateKeyPath and ReportSigning:Required (default false). */
export function reportSigningSourceFromEnv(env: Record<string, string | undefined> = process.env): ReportSigningSource {
  return pemReportSigningSource({
    certificatePath: env.REPORT_SIGNING_CERTIFICATE_PATH ?? '',
    privateKeyPath: env.REPORT_SIGNING_PRIVATE_KEY_PATH ?? '',
    required: (env.REPORT_SIGNING_REQUIRED ?? '').trim().toLowerCase() === 'true',
  });
}

export class ReportSigningLoadError extends Error {}

export type ReportSigningResolution = { ok: true; credential: ReportSigningCredential | null } | { ok: false; message: string };

/**
 * Source ReportCertificateSigning.Resolve: decides how the next signature is applied. A null credential means the visual
 * signature only.
 */
export function resolveReportSigning(source: ReportSigningSource | null, now: Date): ReportSigningResolution {
  if (source === null || (!source.configured && !source.required)) return { ok: true, credential: null };
  if (!source.configured) return { ok: false, message: 'Certificate signing is required, but no report-signing certificate is configured. An administrator must provide the firm\'s certificate before the report can be signed.' };
  let credential: ReportSigningCredential;
  try {
    credential = source.load();
  } catch {
    return { ok: false, message: 'The configured report-signing certificate could not be loaded. An administrator must correct it before the report can be signed.' };
  }
  const problem = validateReportSigningCertificate(credential, now);
  return problem === null ? { ok: true, credential } : { ok: false, message: problem };
}

/** Source ReportCertificateSigning.Validate: the reason a certificate cannot sign a report now, or null when it can. */
export function validateReportSigningCertificate(credential: { certificate: X509Certificate; privateKey: KeyObject | null }, now: Date): string | null {
  const { certificate, privateKey } = credential;
  if (privateKey === null || privateKey.type !== 'private' || !certificate.checkPrivateKey(privateKey))
    return 'The report-signing certificate has no private key and cannot sign.';
  const { notBefore, notAfter } = certificateValidity(certificate);
  if (now < notBefore || now > notAfter)
    return `The report-signing certificate is not valid today (valid ${day(notBefore)} to ${day(notAfter)}). Renew it before signing.`;
  const bits = privateKey.asymmetricKeyType === 'rsa' ? privateKey.asymmetricKeyDetails?.modulusLength ?? 0 : 0;
  if (bits < MINIMUM_RSA_KEY_BITS) return `The report-signing certificate must hold an RSA key of at least ${MINIMUM_RSA_KEY_BITS} bits.`;
  const usage = keyUsage(certificate);
  if (usage !== null && !usage.digitalSignature && !usage.nonRepudiation) return 'The report-signing certificate is not issued for digital signatures.';
  return null;
}

export type ReportSigningStatus = { mode: 'VISUAL' | 'CERTIFICATE'; required: boolean; ready: boolean; subject: string | null; notAfter: string | null; message: string };

/** Source ReportCertificateSigning.Status: what the completion screen may show; never key material or file locations. */
export function reportSigningStatus(source: ReportSigningSource | null, now: Date): ReportSigningStatus {
  const required = source?.required ?? false;
  const resolved = resolveReportSigning(source, now);
  if (!resolved.ok) return { mode: 'CERTIFICATE', required, ready: false, subject: null, notAfter: null, message: resolved.message };
  if (resolved.credential === null)
    return { mode: 'VISUAL', required: false, ready: true, subject: null, notAfter: null,
      message: 'No report-signing certificate is configured. The signed report carries the Partner\'s signature image and firm seal only; it is not tamper-evident.' };
  const { certificate } = resolved.credential;
  return { mode: 'CERTIFICATE', required, ready: true, subject: distinguishedName(certificate.subject), notAfter: certificateValidity(certificate).notAfter.toISOString(),
    message: 'The signed report is certificate-signed: a PDF reader shows any later change to it. Whether readers trust the signer depends on who issued the certificate.' };
}

export type ReportCertificateEvidence = { subject: string; issuer: string; serialNumber: string; thumbprintSha256: string; notAfter: string };

/** Source ReportCertificateSigning.Evidence. */
export function reportCertificateEvidence(certificate: X509Certificate): ReportCertificateEvidence {
  return {
    subject: distinguishedName(certificate.subject), issuer: distinguishedName(certificate.issuer), serialNumber: certificateParts(certificate).serial.toString('hex').toUpperCase(),
    thumbprintSha256: certificateThumbprintSha256(certificate), notAfter: certificateValidity(certificate).notAfter.toISOString(),
  };
}

export const certificateThumbprintSha256 = (certificate: X509Certificate) => createHash('sha256').update(certificate.raw).digest('hex');

export const REPORT_SIGNATURE_STATES = { notCertificateSigned: 'NOT_CERTIFICATE_SIGNED', valid: 'VALID', altered: 'ALTERED', unreadable: 'UNREADABLE' } as const;
export type ReportSignatureVerification = {
  state: (typeof REPORT_SIGNATURE_STATES)[keyof typeof REPORT_SIGNATURE_STATES]; subject: string | null; thumbprintSha256: string | null; message: string;
};

const BYTE_RANGE = /\/ByteRange\s*\[\s*(\d{1,12})\s+(\d{1,12})\s+(\d{1,12})\s+(\d{1,12})\s*\]/g;

/**
 * Source ReportSignatureVerifier.Verify: the signed byte range must cover the whole file and the signature must verify
 * over exactly those bytes. It proves the bytes are unchanged since signing and names the signing certificate.
 */
export function verifyReportSignature(pdf: Uint8Array): ReportSignatureVerification {
  const file = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  const result = (state: ReportSignatureVerification['state'], message: string, subject: string | null = null, thumbprintSha256: string | null = null) =>
    ({ state, subject, thumbprintSha256, message });
  if (file.length < 8 || file.subarray(0, 4).toString('latin1') !== '%PDF') return result('UNREADABLE', 'The file is not a PDF.');
  const matches = [...file.toString('latin1').matchAll(BYTE_RANGE)];
  if (matches.length === 0) return result('NOT_CERTIFICATE_SIGNED', 'The PDF carries no certificate signature.');
  if (matches.length > 1) return result('ALTERED', 'The PDF carries more than one signature dictionary; it was changed after the report was signed.');
  const [start, firstLength, second, secondLength] = matches[0].slice(1, 5).map(Number);
  if (start !== 0 || firstLength <= 0 || second <= firstLength || secondLength <= 0 || second + secondLength !== file.length)
    return result('ALTERED', 'The signature does not cover the whole file: content was added or the signed range was changed after signing.');

  // Between the two signed ranges sits the hex-encoded signature: <3082...00>.
  const gap = file.subarray(firstLength, second);
  const malformed = () => result('UNREADABLE', 'The signature container is malformed.');
  if (gap.length < 4 || gap[0] !== 0x3c || gap[gap.length - 1] !== 0x3e) return malformed();
  const hex = gap.subarray(1, gap.length - 1).toString('latin1');
  if (hex.length % 2 !== 0 || !/^[0-9A-Fa-f]*$/.test(hex)) return malformed();
  const padded = Buffer.from(hex, 'hex');
  const length = derLength(padded);
  if (length === null) return malformed();

  const signed = Buffer.concat([file.subarray(0, firstLength), file.subarray(second, second + secondLength)]);
  const checked = checkDetachedSignature(padded.subarray(0, length), signed);
  if (checked.kind === 'no-single-signer') return result('UNREADABLE', 'The signature does not identify exactly one signing certificate.');
  if (checked.kind === 'invalid') return result('ALTERED', 'The signature does not match the document: it was changed after signing.');
  return result('VALID', 'The document is unchanged since it was certificate-signed.', distinguishedName(checked.signer.subject), certificateThumbprintSha256(checked.signer));
}

/**
 * Detached CMS SignedData (RFC 5652) over content, signed with SHA-256 and RSA PKCS #1 v1.5, carrying the signing
 * certificate and the content-type, signing-time and message-digest attributes, as a PDF adbe.pkcs7.detached signature.
 */
export function createDetachedSignature(content: Uint8Array, credential: ReportSigningCredential, signingTime: Date): Buffer {
  const { certificate, privateKey } = credential;
  const parts = certificateParts(certificate);
  const attributes = [
    der.seq(der.oid(OID.contentType), der.set(der.oid(OID.data))),
    der.seq(der.oid(OID.signingTime), der.set(der.time(signingTime))),
    der.seq(der.oid(OID.messageDigest), der.set(der.octets(createHash('sha256').update(content).digest()))),
  ];
  const signedAttributes = der.setOf(attributes);
  const signature = cryptoSign('sha256', signedAttributes, privateKey);
  const sha256 = der.seq(der.oid(OID.sha256), der.null());
  const signerInfo = der.seq(
    der.int(1), der.seq(parts.issuer, der.tlv(0x02, parts.serial)), sha256,
    Buffer.concat([Buffer.from([0xa0]), signedAttributes.subarray(1)]),
    der.seq(der.oid(OID.rsaEncryption), der.null()), der.octets(signature),
  );
  const signedData = der.seq(der.int(1), der.set(sha256), der.seq(der.oid(OID.data)), der.tlv(0xa0, Buffer.from(certificate.raw)), der.set(signerInfo));
  return der.seq(der.oid(OID.signedData), der.tlv(0xa0, signedData));
}

/**
 * Fills a prepared signature dictionary: the PDF holds exactly one `/ByteRange [0 0 0 0]` placeholder, followed by spaces
 * to fit the real offsets, and one `/Contents <00…00>` hex placeholder after it. The signature covers everything except
 * the hex placeholder, as the source's PDF signer does.
 */
export const embedPdfSignature = (prepared: Uint8Array, credential: ReportSigningCredential, signingTime: Date): Buffer =>
  embedPdfContainer(prepared, content => createDetachedSignature(content, credential, signingTime));

/** The same with a signature container made elsewhere for the signed bytes. */
export function embedPdfContainer(prepared: Uint8Array, make: (content: Buffer) => Buffer): Buffer {
  const pdf = Buffer.from(prepared);
  const text = pdf.toString('latin1');
  const range = /\/ByteRange\s*\[\s*0\s+0\s+0\s+0\s*\] */g;
  const ranges = [...text.matchAll(range)];
  if (ranges.length !== 1) throw new Error('The prepared PDF must hold exactly one signature byte-range placeholder.');
  const rangeAt = ranges[0].index!;
  const contents = /\/Contents\s*<(0+)>/g;
  contents.lastIndex = rangeAt;
  const placeholder = contents.exec(text);
  if (!placeholder) throw new Error('The prepared PDF must hold a signature contents placeholder after its byte range.');
  const gapStart = placeholder.index + placeholder[0].length - placeholder[1].length - 2;
  const gapEnd = placeholder.index + placeholder[0].length;
  const byteRange = `/ByteRange [0 ${gapStart} ${gapEnd} ${pdf.length - gapEnd}]`;
  if (byteRange.length > ranges[0][0].length) throw new Error('The byte-range placeholder is too short for this document.');
  pdf.write(byteRange.padEnd(ranges[0][0].length, ' '), rangeAt, 'latin1');
  const signed = Buffer.concat([pdf.subarray(0, gapStart), pdf.subarray(gapEnd)]);
  const signature = make(signed).toString('hex');
  if (signature.length > placeholder[1].length) throw new Error('The signature contents placeholder is too small for this signature.');
  pdf.write(signature.padEnd(placeholder[1].length, '0'), gapStart + 1, 'latin1');
  return pdf;
}

// --- Minimal DER (X.690) reading and writing for X.509 and CMS -------------------------------------------------------

const OID = {
  data: '1.2.840.113549.1.7.1', signedData: '1.2.840.113549.1.7.2', contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5', rsaEncryption: '1.2.840.113549.1.1.1', sha256WithRsa: '1.2.840.113549.1.1.11', sha384WithRsa: '1.2.840.113549.1.1.12',
  sha512WithRsa: '1.2.840.113549.1.1.13', sha256: '2.16.840.1.101.3.4.2.1', sha384: '2.16.840.1.101.3.4.2.2', sha512: '2.16.840.1.101.3.4.2.3',
  keyUsage: '2.5.29.15', subjectKeyIdentifier: '2.5.29.14',
} as const;
export const DIGESTS: Record<string, string> = { [OID.sha256]: 'sha256', [OID.sha384]: 'sha384', [OID.sha512]: 'sha512' };
const SIGNATURES: Record<string, string> = {
  [OID.sha256WithRsa]: 'sha256', [OID.sha384WithRsa]: 'sha384', [OID.sha512WithRsa]: 'sha512',
  '1.2.840.10045.4.3.2': 'sha256', '1.2.840.10045.4.3.3': 'sha384', '1.2.840.10045.4.3.4': 'sha512',
};

type Node = { tag: number; start: number; header: number; end: number; source: Buffer };
const value = (node: Node) => node.source.subarray(node.start + node.header, node.end);
const whole = (node: Node) => node.source.subarray(node.start, node.end);

function read(source: Buffer, offset: number, limit = source.length): Node {
  if (offset + 2 > limit) throw new RangeError('DER truncated');
  const tag = source[offset];
  if ((tag & 0x1f) === 0x1f) throw new RangeError('DER high tag number');
  let length = source[offset + 1];
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 4 || offset + 2 + count > limit) throw new RangeError('DER length');
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + source[offset + 2 + i];
    header += count;
  }
  const end = offset + header + length;
  if (end > limit) throw new RangeError('DER truncated');
  return { tag, start: offset, header, end, source };
}

function children(node: Node): Node[] {
  const items: Node[] = [];
  for (let at = node.start + node.header; at < node.end;) { const child = read(node.source, at, node.end); items.push(child); at = child.end; }
  return items;
}

function decodeOid(node: Node): string {
  if (node.tag !== 0x06) throw new RangeError('DER OID expected');
  const bytes = value(node);
  const parts: number[] = [];
  let current = 0;
  for (const byte of bytes) { current = current * 128 + (byte & 0x7f); if (!(byte & 0x80)) { parts.push(current); current = 0; } }
  const first = parts.shift() ?? 0;
  return [first < 80 ? Math.floor(first / 40) : 2, first < 80 ? first % 40 : first - 80, ...parts].join('.');
}

/** Source DerLength: the outer SEQUENCE's total length, so zero padding after the signature is ignored exactly. */
function derLength(bytes: Buffer): number | null {
  if (bytes.length < 2 || bytes[0] !== 0x30) return null;
  let header: number, length: number;
  if (bytes[1] < 0x80) { header = 2; length = bytes[1]; }
  else {
    const count = bytes[1] & 0x7f;
    if (count < 1 || count > 3 || bytes.length < 2 + count) return null;
    header = 2 + count; length = 0;
    for (let i = 0; i < count; i++) length = (length << 8) | bytes[2 + i];
  }
  return header + length <= bytes.length ? header + length : null;
}

const der = {
  tlv(tag: number, ...parts: Buffer[]) {
    const body = Buffer.concat(parts);
    const n = body.length;
    const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  },
  seq: (...parts: Buffer[]) => der.tlv(0x30, ...parts),
  set: (...parts: Buffer[]) => der.tlv(0x31, ...parts),
  /** A DER SET OF: elements in ascending order of their encodings. */
  setOf: (parts: Buffer[]) => der.tlv(0x31, ...[...parts].sort(Buffer.compare)),
  null: () => Buffer.from([0x05, 0x00]),
  octets: (bytes: Buffer) => der.tlv(0x04, bytes),
  int(n: number) { return der.tlv(0x02, Buffer.from([n])); },
  oid(dotted: string) {
    const [a, b, ...rest] = dotted.split('.').map(Number);
    const bytes: number[] = [a * 40 + b];
    for (const part of rest) {
      const chunk = [part & 0x7f];
      for (let v = Math.floor(part / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
      bytes.push(...chunk);
    }
    return der.tlv(0x06, Buffer.from(bytes));
  },
  /** RFC 5280 time: UTCTime through 2049, GeneralizedTime after. */
  time(date: Date) {
    const iso = date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:T]/g, '');
    return date.getUTCFullYear() < 2050 ? der.tlv(0x17, Buffer.from(iso.slice(2), 'latin1')) : der.tlv(0x18, Buffer.from(iso, 'latin1'));
  },
};

/** X.509 fields read from DER: issuer Name, serial INTEGER bytes, validity and extensions. */
function certificateParts(certificate: X509Certificate) {
  const raw = Buffer.from(certificate.raw);
  const tbs = children(children(read(raw, 0))[0]);
  const offset = tbs[0].tag === 0xa0 ? 1 : 0;
  const [serial, , issuer, validity] = tbs.slice(offset, offset + 4);
  const extensions = tbs.find(node => node.tag === 0xa3);
  return { serial: Buffer.from(value(serial)), issuer: Buffer.from(whole(issuer)), validity: children(validity), extensions: extensions ? children(children(extensions)[0]) : [] };
}

function decodeTime(node: Node): Date {
  const text = value(node).toString('latin1');
  const match = node.tag === 0x17 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text) : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(text);
  if (!match) throw new RangeError('X.509 time');
  const year = node.tag === 0x17 ? (Number(match[1]) < 50 ? 2000 : 1900) + Number(match[1]) : Number(match[1]);
  return new Date(Date.UTC(year, Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])));
}

function certificateValidity(certificate: X509Certificate) {
  const [notBefore, notAfter] = certificateParts(certificate).validity;
  return { notBefore: decodeTime(notBefore), notAfter: decodeTime(notAfter) };
}

/** The KeyUsage extension's digitalSignature and nonRepudiation bits, or null when the certificate has none. */
function keyUsage(certificate: X509Certificate): { digitalSignature: boolean; nonRepudiation: boolean } | null {
  for (const extension of certificateParts(certificate).extensions) {
    const parts = children(extension);
    if (decodeOid(parts[0]) !== OID.keyUsage) continue;
    const bits = value(read(Buffer.from(value(parts[parts.length - 1])), 0));
    const first = bits.length > 1 ? bits[1] : 0;
    return { digitalSignature: (first & 0x80) !== 0, nonRepudiation: (first & 0x40) !== 0 };
  }
  return null;
}

function subjectKeyIdentifier(certificate: X509Certificate): Buffer | null {
  for (const extension of certificateParts(certificate).extensions) {
    const parts = children(extension);
    if (decodeOid(parts[0]) === OID.subjectKeyIdentifier) return Buffer.from(value(read(Buffer.from(value(parts[parts.length - 1])), 0)));
  }
  return null;
}

/** .NET X500DistinguishedName.Name order: the most specific name first, separated by commas. */
const distinguishedName = (name: string) => name.split('\n').filter(Boolean).reverse().join(', ');
const day = (date: Date) => date.toISOString().slice(0, 10);

/** Verifies `bytes` with the algorithm named in the file; `digest` is the one named beside it, where there is one. */
export function signatureHolds(algorithm: Node, digest: string | null, bytes: Uint8Array, signature: Buffer, key: KeyObject): boolean {
  const [name, parameters] = children(algorithm), oid = decodeOid(name!);
  const rsa = key.asymmetricKeyType === 'rsa';
  if (rsa && oid === '1.2.840.113549.1.1.10') {
    const hash = parameters && children(parameters).find(node => node.tag === 0xa0);
    const chosen = hash ? DIGESTS[decodeOid(children(children(hash)[0]!)[0]!)] : undefined;
    return Boolean(chosen && (!digest || digest === chosen))
      && cryptoVerify(chosen!, bytes, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_AUTO }, signature);
  }
  const chosen = oid === OID.rsaEncryption ? digest : SIGNATURES[oid];
  if (!chosen || (digest && digest !== chosen) || rsa !== oid.startsWith('1.2.840.113549.1.1.') || !(rsa || key.asymmetricKeyType === 'ec')) return false;
  return cryptoVerify(chosen, bytes, key, signature);
}

type SignatureCheck = { kind: 'valid'; signer: X509Certificate } | { kind: 'invalid' } | { kind: 'no-single-signer' };

/**
 * SignedCms.Decode and CheckSignature(verifySignatureOnly: true) for a detached signature: a container that cannot be
 * decoded or does not verify is reported as not matching, as the source's CryptographicException is.
 */
function checkDetachedSignature(container: Buffer, content: Buffer): SignatureCheck {
  let signedData: Node[];
  try {
    const info = children(read(container, 0));
    if (container.length !== read(container, 0).end || decodeOid(info[0]) !== OID.signedData || info[1]?.tag !== 0xa0) return { kind: 'invalid' };
    signedData = children(children(info[1])[0]);
  } catch { return { kind: 'invalid' }; }
  try {
    const encapsulated = children(signedData[2]);
    if (decodeOid(encapsulated[0]) !== OID.data || encapsulated.length !== 1) return { kind: 'invalid' };
    const certificatesNode = signedData.find(node => node.tag === 0xa0);
    const certificates = certificatesNode ? children(certificatesNode).map(node => new X509Certificate(whole(node))) : [];
    const signerInfos = children(signedData[signedData.length - 1]);
    if (signedData[signedData.length - 1].tag !== 0x31) return { kind: 'invalid' };
    if (signerInfos.length !== 1) return { kind: 'no-single-signer' };
    const info = children(signerInfos[0]);
    const [, sid, digestAlgorithm] = info;
    const signer = certificates.find(certificate => {
      if (sid.tag === 0x30) {
        const [issuer, serial] = children(sid);
        const parts = certificateParts(certificate);
        return whole(issuer).equals(parts.issuer) && value(serial).equals(parts.serial);
      }
      return sid.tag === 0x80 && subjectKeyIdentifier(certificate)?.equals(value(sid)) === true;
    });
    if (!signer) return { kind: 'no-single-signer' };
    const digest = DIGESTS[decodeOid(children(digestAlgorithm)[0])];
    if (!digest) return { kind: 'invalid' };
    const attributesNode = info[3].tag === 0xa0 ? info[3] : null;
    const rest = info.slice(attributesNode ? 4 : 3);
    if (rest[1]?.tag !== 0x04) return { kind: 'invalid' };
    let signedBytes: Buffer = content;
    if (attributesNode) {
      const attributes = children(attributesNode).map(children);
      const find = (oid: string) => attributes.filter(attribute => decodeOid(attribute[0]) === oid);
      const contentType = find(OID.contentType), messageDigest = find(OID.messageDigest);
      if (contentType.length !== 1 || messageDigest.length !== 1) return { kind: 'invalid' };
      if (decodeOid(children(contentType[0][1])[0]) !== OID.data) return { kind: 'invalid' };
      const expected = value(children(messageDigest[0][1])[0]);
      if (!createHash(digest).update(content).digest().equals(expected)) return { kind: 'invalid' };
      signedBytes = Buffer.concat([Buffer.from([0x31]), whole(attributesNode).subarray(1)]);
    }
    return signatureHolds(rest[0], digest, signedBytes, Buffer.from(value(rest[1])), signer.publicKey) ? { kind: 'valid', signer } : { kind: 'invalid' };
  } catch { return { kind: 'invalid' }; }
}

/** The DER reader and writer, for the certificate checks of report-signature-check.ts and for certificates made in tests. */
export const reportSigningDer = { ...der, read, children, value, whole };
export type DerNode = Node;
export { certificateParts, certificateValidity, decodeOid, decodeTime, derLength, distinguishedName, keyUsage };
