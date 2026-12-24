import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import {
  DIGESTS, certificateParts, certificateValidity, decodeOid, decodeTime, derLength, distinguishedName, keyUsage, reportSigningDer as der, signatureHolds, type DerNode,
} from './report-signing.js';

/**
 * Checks a report that the Partner signed with a personal certificate (R23-D06, docs/parity D-P77): a PAdES signature
 * over the whole file (ETSI EN 319 142-1, baseline level T), a trusted timestamp (RFC 3161) and the state of both
 * certificates at the provider (OCSP, RFC 6960, or a revocation list, RFC 5280). Trust is direct: each certificate must
 * be issued by a certificate authority that the firm has accepted. Whatever cannot be proved is refused.
 */
export class ReportSignatureError extends Error {}
const refuse = (message: string): never => { throw new ReportSignatureError(message); };
const { read, children, value, whole } = der;
const only = <T>(items: T[]): T => items.length === 1 ? items[0]! : refuse('The signature in the file is malformed.');

const OID = {
  signedData: '1.2.840.113549.1.7.2', data: '1.2.840.113549.1.7.1', timestampInfo: '1.2.840.113549.1.9.16.1.4',
  contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4',
  signingCertificate: '1.2.840.113549.1.9.16.2.12', signingCertificateV2: '1.2.840.113549.1.9.16.2.47', timestamp: '1.2.840.113549.1.9.16.2.14',
  authorityAccess: '1.3.6.1.5.5.7.1.1', ocsp: '1.3.6.1.5.5.7.48.1', ocspBasic: '1.3.6.1.5.5.7.48.1.1', ocspNonce: '1.3.6.1.5.5.7.48.1.2',
  extendedKeyUsage: '2.5.29.37', timestamping: '1.3.6.1.5.5.7.3.8', ocspSigning: '1.3.6.1.5.5.7.3.9', revocationLists: '2.5.29.31', listScope: '2.5.29.28',
} as const;
const MINUTE = 60_000, CLOCK_DIFFERENCE = 5 * MINUTE, DAY = 24 * 60 * MINUTE;
const day = (date: Date) => date.toISOString().slice(0, 10);

const extension = (certificate: X509Certificate, oid: string) => {
  const found = certificateParts(certificate).extensions.map(children).find(parts => decodeOid(parts[0]!) === oid);
  return found ? { critical: found.length === 3 && value(found[1]!)[0] === 0xff, content: read(Buffer.from(value(found.at(-1)!)), 0) } : null;
};
const extendedUses = (certificate: X509Certificate) => { const uses = extension(certificate, OID.extendedKeyUsage); return uses && { critical: uses.critical, uses: children(uses.content).map(decodeOid) }; };

/** Why a certificate is not strong enough to rely on, or null. */
export function weakKey(certificate: X509Certificate): string | null {
  const { asymmetricKeyType: type, asymmetricKeyDetails: details } = certificate.publicKey;
  if (type === 'rsa' && (details?.modulusLength ?? 0) >= 2048) return null;
  if (type === 'ec' && ['prime256v1', 'secp384r1', 'secp521r1'].includes(details?.namedCurve ?? '')) return null;
  return 'The certificate needs an RSA key of at least 2048 bits or a P-256, P-384 or P-521 key.';
}
export const issuedBy = (certificate: X509Certificate, authority: X509Certificate) => {
  try { return authority.ca && certificate.checkIssued(authority) && certificate.verify(authority.publicKey); } catch { return false; }
};
const validAt = (certificate: X509Certificate, at: Date) => { const { notBefore, notAfter } = certificateValidity(certificate); return at >= notBefore && at <= notAfter; };

/** Why this certificate cannot be a Partner's signing certificate, or null when it can. */
export function signingCertificateProblem(certificate: X509Certificate, now: Date): string | null {
  const { notBefore, notAfter } = certificateValidity(certificate), usage = keyUsage(certificate);
  if (now < notBefore || now > notAfter) return `The certificate is not valid today (valid ${day(notBefore)} to ${day(notAfter)}).`;
  if (certificate.ca) return 'This is the certificate of a certificate authority, not of a person.';
  if (usage && !usage.digitalSignature && !usage.nonRepudiation) return 'The certificate is not issued for digital signatures.';
  return weakKey(certificate);
}

type Signed = { signer: X509Certificate; signature: Buffer; unsigned: DerNode[][]; content: Buffer | null };
/**
 * One signer over `detached`, or over the content inside the container, with the attributes that both formats require:
 * the content type, the digest and the reference to the exact signing certificate.
 */
function readSigned(container: Buffer, contentType: string, detached: Buffer | null): Signed {
  const [type, body] = children(read(container, 0));
  if (decodeOid(type!) !== OID.signedData || body?.tag !== 0xa0) return refuse('The signature in the file is malformed.');
  const signedData = children(children(body)[0]!), [encapsulatedType, encapsulated] = children(signedData[2]!);
  if (decodeOid(encapsulatedType!) !== contentType || Boolean(encapsulated) === Boolean(detached)) return refuse('The signature in the file is malformed.');
  const content = encapsulated ? Buffer.from(value(children(encapsulated)[0]!)) : null;
  const certificates = signedData.filter(node => node.tag === 0xa0).flatMap(children).filter(node => node.tag === 0x30).map(node => new X509Certificate(whole(node)));
  const info = children(only(children(signedData.at(-1)!)));
  const attributes = info[3]?.tag === 0xa0 ? info[3] : refuse('The signature in the file is malformed.');
  const [algorithm, signatureNode, unsignedNode] = info.slice(4);
  const digest = DIGESTS[decodeOid(children(info[2]!)[0]!)] ?? refuse('The signature uses a digest that is not accepted. Use SHA-256 or stronger.');
  const signed = children(attributes).map(children);
  const attribute = (oid: string) => children(only(signed.filter(parts => decodeOid(parts[0]!) === oid))[1]!);
  const bytes = detached ?? content!;
  if (decodeOid(only(attribute(OID.contentType))) !== contentType) refuse('The signature in the file is malformed.');
  if (!createHash(digest).update(bytes).digest().equals(value(only(attribute(OID.messageDigest))))) refuse('The file was changed after it was signed.');

  const second = signed.some(parts => decodeOid(parts[0]!) === OID.signingCertificateV2);
  const reference = children(children(children(only(attribute(second ? OID.signingCertificateV2 : OID.signingCertificate)))[0]!)[0]!);
  const named = reference[0]!.tag === 0x30;
  // The first form of the reference, still used by timestamp authorities, is always SHA-1.
  const referenceDigest = !second ? 'sha1' : named ? DIGESTS[decodeOid(children(reference[0]!)[0]!)] : 'sha256';
  const hash = value(reference[named ? 1 : 0]!);
  if (!referenceDigest || (!second && contentType === OID.data)) return refuse('The signature does not name its certificate as the PAdES format requires.');
  const signer = certificates.find(certificate => createHash(referenceDigest).update(certificate.raw).digest().equals(hash)) ?? refuse('The signature does not contain its signing certificate.');
  const { issuer, serial } = certificateParts(signer), id = info[1]!;
  if (id.tag === 0x30 && !(whole(children(id)[0]!).equals(issuer) && value(children(id)[1]!).equals(serial))) refuse('The signature in the file is malformed.');
  const signature = Buffer.from(value(signatureNode!));
  const covered = Buffer.concat([Buffer.from([0x31]), whole(attributes).subarray(1)]);
  if (!signatureHolds(algorithm!, digest, covered, signature, signer.publicKey)) refuse('The signature does not match its certificate.');
  return { signer, signature, unsigned: unsignedNode?.tag === 0xa1 ? children(unsignedNode).map(children) : [], content };
}

function readTimestamp(token: Buffer, signature: Buffer): { at: Date; signer: X509Certificate } {
  const { signer, content } = readSigned(token, OID.timestampInfo, null);
  const info = children(read(content!, 0)), [algorithm, imprint] = children(info[2]!), digest = DIGESTS[decodeOid(children(algorithm!)[0]!)];
  if (!digest || !createHash(digest).update(signature).digest().equals(value(imprint!))) refuse('The timestamp belongs to another signature.');
  const time = info[4]!, text = value(time).toString('latin1');
  if (time.tag !== 0x18 || !/^\d{14}(\.\d+)?Z$/.test(text)) refuse('The timestamp in the file is malformed.');
  const [y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(text)!.slice(1).map(Number);
  const uses = extendedUses(signer);
  if (!uses?.critical || uses.uses.length !== 1 || uses.uses[0] !== OID.timestamping) refuse('The timestamp was not made by a timestamp authority.');
  return { at: new Date(Date.UTC(y!, mo! - 1, d, h, mi, s)), signer };
}

// --- Revocation ------------------------------------------------------------------------------------------------------

export type RevocationEvidence = { source: 'OCSP' | 'CRL'; producedAt: string; sha256: string };
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const MOST_BYTES = 10_000_000;

async function download(fetcher: Fetch, url: string, init: RequestInit): Promise<Buffer> {
  const response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MOST_BYTES) { await response.body?.cancel(); throw new Error('unavailable'); }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) { size += part.byteLength; if (size > MOST_BYTES) throw new Error('unavailable'); parts.push(part); }
  return Buffer.concat(parts);
}
const web = (node: DerNode) => { const url = value(node).toString('latin1'); return node.tag === 0x86 && /^https?:\/\//i.test(url) && URL.canParse(url) ? [url] : []; };
function ocspAddresses(certificate: X509Certificate) {
  const access = extension(certificate, OID.authorityAccess);
  return access ? children(access.content).map(children).flatMap(([method, location]) => decodeOid(method!) === OID.ocsp ? web(location!) : []) : [];
}
function listAddresses(certificate: X509Certificate) {
  const points = extension(certificate, OID.revocationLists);
  return points ? children(points.content).flatMap(point => children(point).filter(node => node.tag === 0xa0)).flatMap(children).filter(node => node.tag === 0xa0).flatMap(children).flatMap(web) : [];
}
/** The key as the authority's certificate writes it: OCSP names an issuer by the digest of these bits. */
const keyBits = (certificate: X509Certificate) => {
  const info = children(read(Buffer.from(certificate.publicKey.export({ type: 'spki', format: 'der' })), 0));
  return value(info[1]!).subarray(1);
};
const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest();
const subject = (certificate: X509Certificate) => {
  const parts = children(children(read(Buffer.from(certificate.raw), 0))[0]!);
  return whole(parts[(parts[0]!.tag === 0xa0 ? 1 : 0) + 4]!);
};
const time = (node: DerNode) => decodeTime(node);
const revoked = (): never => refuse('The certificate was cancelled by its provider. It can no longer sign.');

async function askOcsp(fetcher: Fetch, certificate: X509Certificate, authority: X509Certificate, now: Date): Promise<RevocationEvidence | null> {
  const serial = certificateParts(certificate).serial, nonce = der.octets(randomBytes(16));
  const id = der.seq(der.seq(der.oid('1.3.14.3.2.26'), der.null()), der.octets(sha1(subject(authority))), der.octets(sha1(keyBits(authority))), der.tlv(0x02, serial));
  const request = der.seq(der.seq(der.seq(der.seq(id)), der.tlv(0xa2, der.seq(der.seq(der.oid(OID.ocspNonce), der.octets(nonce))))));
  for (const url of ocspAddresses(certificate)) {
    let answer: Buffer;
    try { answer = await download(fetcher, url, { method: 'POST', headers: { 'content-type': 'application/ocsp-request', accept: 'application/ocsp-response' }, body: new Uint8Array(request) }); } catch { continue; }
    try {
      const [status, body] = children(read(answer, 0));
      if (value(status!)[0] !== 0 || !body) continue;
      const [kind, inner] = children(children(body)[0]!);
      if (decodeOid(kind!) !== OID.ocspBasic) continue;
      const [data, algorithm, signature, extra] = children(read(Buffer.from(value(inner!)), 0));
      const helpers = extra ? children(children(extra)[0]!).map(node => new X509Certificate(whole(node))) : [];
      // The authority answers itself or through a responder that it certified for this purpose.
      const responders = [authority, ...helpers.filter(helper => issuedBy(helper, authority) && validAt(helper, now) && extendedUses(helper)?.uses.includes(OID.ocspSigning))];
      if (!responders.some(responder => signatureHolds(algorithm!, null, whole(data!), Buffer.from(value(signature!).subarray(1)), responder.publicKey))) continue;
      const parts = children(data!).filter(node => node.tag !== 0xa0), [, produced, responses] = parts;
      const echoed = parts.at(-1)!.tag === 0xa1 ? children(children(parts.at(-1)!)[0]!).map(children).find(entry => decodeOid(entry[0]!) === OID.ocspNonce) : undefined;
      if (echoed && !Buffer.from(value(echoed.at(-1)!)).equals(nonce)) continue;
      for (const single of children(responses!).map(children)) {
        const [, nameHash, keyHash, number] = children(single[0]!);
        if (!value(number!).equals(serial) || !value(nameHash!).equals(sha1(subject(authority))) || !value(keyHash!).equals(sha1(keyBits(authority)))) continue;
        const from = time(single[2]!), until = single[3]?.tag === 0xa0 ? time(children(single[3])[0]!) : new Date(from.getTime() + DAY);
        if (from.getTime() > now.getTime() + CLOCK_DIFFERENCE || until < now) continue;
        if (single[1]!.tag === 0xa1) revoked();
        if (single[1]!.tag === 0x80) return { source: 'OCSP', producedAt: time(produced!).toISOString(), sha256: createHash('sha256').update(answer).digest('hex') };
      }
    } catch (error) { if (error instanceof ReportSignatureError) throw error; }
  }
  return null;
}

async function readList(fetcher: Fetch, certificate: X509Certificate, authority: X509Certificate, now: Date): Promise<RevocationEvidence | null> {
  for (const url of listAddresses(certificate)) {
    try {
      const answer = await download(fetcher, url, { method: 'GET' });
      const [list, algorithm, signature] = children(read(answer, 0));
      if (!signatureHolds(algorithm!, null, whole(list!), Buffer.from(value(signature!).subarray(1)), authority.publicKey)) continue;
      const parts = children(list!), at = parts[0]!.tag === 0x02 ? 2 : 1;
      if (!whole(parts[at]!).equals(subject(authority))) continue;
      const from = time(parts[at + 1]!), dated = [0x17, 0x18].includes(parts[at + 2]?.tag ?? 0), until = dated ? time(parts[at + 2]!) : new Date(from.getTime() + DAY);
      if (from.getTime() > now.getTime() + CLOCK_DIFFERENCE || until < now) continue;
      // A list that covers only part of the certificates, or only changes, does not prove that this one is good.
      const partial = parts.filter(node => node.tag === 0xa0).flatMap(node => children(children(node)[0]!)).map(children).some(entry => {
        if (entry.length !== 3 || value(entry[1]!)[0] !== 0xff) return false;
        return decodeOid(entry[0]!) !== OID.listScope || children(read(Buffer.from(value(entry[2]!)), 0)).some(node => ![0xa0, 0x81].includes(node.tag));
      });
      if (partial) continue;
      const entries = parts[at + (dated ? 3 : 2)], serial = certificateParts(certificate).serial;
      if (entries?.tag === 0x30 && children(entries).some(entry => value(children(entry)[0]!).equals(serial))) revoked();
      return { source: 'CRL', producedAt: from.toISOString(), sha256: createHash('sha256').update(answer).digest('hex') };
    } catch (error) { if (error instanceof ReportSignatureError) throw error; }
  }
  return null;
}

/** Asks the provider now whether the certificate is still good. No clear answer means no. */
export async function requireNotRevoked(certificate: X509Certificate, authority: X509Certificate, now: Date, fetcher: Fetch = fetch): Promise<RevocationEvidence> {
  return await askOcsp(fetcher, certificate, authority, now) ?? await readList(fetcher, certificate, authority, now)
    ?? refuse('The certificate provider could not confirm that the certificate is still valid. Try again later.');
}

// --- The signed report -----------------------------------------------------------------------------------------------

export type ReportSignatureEvidence = {
  subject: string; issuer: string; serialNumber: string; thumbprintSha256: string; notAfter: string;
  timestampAt: string; timestampAuthority: string; certificateStatus: RevocationEvidence; timestampStatus: RevocationEvidence;
};

/** The signed bytes and the signature container of the one signature that covers the whole file. */
function coveredFile(file: Buffer): { content: Buffer; container: Buffer } {
  const text = file.toString('latin1'), ranges = [...text.matchAll(/\/ByteRange\s*\[\s*(\d{1,10})\s+(\d{1,10})\s+(\d{1,10})\s+(\d{1,10})\s*\]/g)];
  if (!ranges.length) refuse('The file has no certificate signature.');
  if (ranges.length > 1) refuse('The signed file must hold exactly one signature. Sign the downloaded copy once.');
  const [start, first, second, length] = ranges[0]!.slice(1).map(Number) as [number, number, number, number];
  if (start !== 0 || second <= first || second + length !== file.length)
    refuse('The signature does not cover the whole file. Choose a signature with a timestamp (PAdES level B-T) and add nothing after it.');
  if ((text.match(/\/SubFilter\s*\/[\w.]+/g) ?? []).map(name => name.replace(/\s/g, '')).join() !== '/SubFilter/ETSI.CAdES.detached') refuse('The signature is not in the PAdES format.');
  const gap = text.slice(first, second);
  if (!/^<[0-9A-Fa-f]*>$/.test(gap) || gap.length % 2) return refuse('The signature in the file is malformed.');
  const padded = Buffer.from(gap.slice(1, -1), 'hex'), end = derLength(padded) ?? refuse('The signature in the file is malformed.');
  return { content: Buffer.concat([file.subarray(0, first), file.subarray(second)]), container: padded.subarray(0, end) };
}

export async function checkReportSignature(options: {
  signed: Uint8Array; certificate: X509Certificate; authorities: readonly X509Certificate[]; now: Date; fetch?: Fetch;
}): Promise<ReportSignatureEvidence> {
  const { certificate, authorities, now } = options, file = Buffer.from(options.signed);
  const accepted = (item: X509Certificate, what: string) => authorities.find(authority => validAt(authority, now) && issuedBy(item, authority))
    ?? refuse(`The ${what} is not from a certificate provider that the firm has accepted.`);
  try {
    const { content, container } = coveredFile(file);
    const signature = readSigned(container, OID.data, content);
    if (!signature.signer.raw.equals(certificate.raw)) refuse('The report was signed with another certificate than the one recorded for you.');
    const problem = signingCertificateProblem(certificate, now);
    if (problem) refuse(problem);
    const authority = accepted(certificate, 'signing certificate');

    const token = signature.unsigned.filter(parts => decodeOid(parts[0]!) === OID.timestamp);
    if (!token.length) refuse('The signature has no trusted timestamp. Choose a signature with a timestamp (PAdES level B-T).');
    const stamp = readTimestamp(Buffer.from(whole(only(children(only(token)[1]!)))), signature.signature);
    const stampAuthority = accepted(stamp.signer, 'timestamp');
    if (!validAt(stamp.signer, stamp.at) || !validAt(certificate, stamp.at) || weakKey(stamp.signer)) refuse('The certificate or the timestamp was not valid when the report was signed.');
    if (stamp.at.getTime() > now.getTime() + CLOCK_DIFFERENCE) refuse('The timestamp lies in the future.');
    const [certificateStatus, timestampStatus] = await Promise.all([
      requireNotRevoked(certificate, authority, now, options.fetch), requireNotRevoked(stamp.signer, stampAuthority, now, options.fetch)]);
    return {
      subject: distinguishedName(certificate.subject), issuer: distinguishedName(certificate.issuer), serialNumber: certificateParts(certificate).serial.toString('hex').toUpperCase(),
      thumbprintSha256: createHash('sha256').update(certificate.raw).digest('hex'), notAfter: certificateValidity(certificate).notAfter.toISOString(),
      timestampAt: stamp.at.toISOString(), timestampAuthority: distinguishedName(stamp.signer.subject), certificateStatus, timestampStatus,
    };
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError || (error as { code?: string }).code?.startsWith?.('ERR_')) refuse('The signature in the file is malformed.');
    throw error;
  }
}

/** Reads one certificate from PEM text or from the base64 of a .cer file. */
export function readCertificate(text: string): X509Certificate {
  try {
    if ((text.match(/-----BEGIN /g) ?? []).length > 1 || /PRIVATE KEY/.test(text)) throw new Error('one certificate');
    return new X509Certificate(text.includes('-----BEGIN ') ? text : Buffer.from(text, 'base64'));
  } catch { return refuse('Choose the file of one certificate (.cer, .crt or .pem) without a private key.'); }
}
