import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Der = typeof import('../src/platform/report-signing.js')['reportSigningDer'];
type SignOptions = { who?: string; timestamp?: string | null; pss?: boolean; cades?: boolean; stampOver?: Buffer };

/**
 * A certificate provider for tests: OpenSSL makes the certificates, the signatures, the timestamps and the answers about
 * cancelled certificates, so our checks are measured against another implementation. It listens on this machine only.
 */
export async function startSigningProvider(der: Der) {
  const directory = mkdtempSync(join(tmpdir(), 'signing-provider-')), path = (name: string) => join(directory, name);
  const openssl = (...args: string[]) => execFileSync('openssl', args, { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  const provider = { ocsp: true, list: true, staleList: false };
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part)).on('end', () => {
      try {
        if (request.url === '/list.crl' && provider.list) {
          openssl('ca', '-gencrl', '-config', 'ca.cnf', '-out', 'list.pem', ...(provider.staleList ? ['-crl_lastupdate', '20200101000000Z', '-crl_nextupdate', '20200201000000Z'] : ['-crlhours', '2']));
          openssl('crl', '-in', 'list.pem', '-outform', 'DER', '-out', 'list.crl');
          return response.end(readFileSync(path('list.crl')));
        }
        if (request.url === '/ocsp' && provider.ocsp) {
          writeFileSync(path('request.ocsp'), Buffer.concat(parts));
          openssl('ocsp', '-index', 'index.txt', '-CA', 'ca.crt', '-rsigner', 'responder.crt', '-rkey', 'responder.key', '-reqin', 'request.ocsp', '-respout', 'answer.ocsp', '-nmin', '30');
          return response.writeHead(200, { 'content-type': 'application/ocsp-response' }).end(readFileSync(path('answer.ocsp')));
        }
        response.writeHead(503).end();
      } catch { response.writeHead(500).end(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const state = `authorityInfoAccess=OCSP;URI:${origin}/ocsp\ncrlDistributionPoints=URI:${origin}/list.crl\n`;
  writeFileSync(path('ca.cnf'), `[ca]\ndefault_ca=d\n[d]\ndir=${directory}\ndatabase=${path('index.txt')}\nnew_certs_dir=${directory}\nserial=${path('serial')}\ncertificate=${path('ca.crt')}\nprivate_key=${path('ca.key')}\n`
    + 'default_md=sha256\ndefault_days=30\npolicy=p\nunique_subject=no\nemail_in_dn=no\n[p]\ncountryName=optional\norganizationName=optional\ncommonName=supplied\n'
    + `[person]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,nonRepudiation\n${state}`
    + `[silent]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n`
    + `[timestamp]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,timeStamping\n${state}`
    + '[responder]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=OCSPSigning\n'
    + `[tsa]\nserial=${path('tsa-serial')}\ncrypto_device=builtin\ndefault_policy=1.2.3.4.1\ndigests=sha256\nsigner_digest=sha256\naccuracy=secs:1\nordering=yes\ntsa_name=no\ness_cert_id_chain=no\ness_cert_id_alg=sha256\n`);
  writeFileSync(path('index.txt'), ''); writeFileSync(path('serial'), '1001'); writeFileSync(path('tsa-serial'), '01');
  const authority = (name: string, common: string) => {
    openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc', '-keyout', `${name}.key`, '-out', `${name}.crt`, '-days', '3650', '-subj', `/C=QA/O=Test Trust Services/CN=${common}`,
      '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
    return new X509Certificate(readFileSync(path(`${name}.crt`)));
  };
  const ca = authority('ca', 'Test Issuing CA'), stranger = authority('stranger', 'Unknown CA');
  /** Issues a certificate and keeps its key, as a card or a signing service would. */
  const issue = (name: string, common: string, { profile = 'person', key = ['rsa:2048'], start, end, by = 'ca' }: { profile?: string; key?: string[]; start?: string; end?: string; by?: string } = {}) => {
    openssl('req', '-new', '-newkey', ...key, '-noenc', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/C=QA/O=Test Audit Firm/CN=${common}`);
    openssl('ca', '-batch', '-notext', '-config', 'ca.cnf', '-extensions', profile, '-in', `${name}.csr`, '-out', `${name}.crt`, '-cert', `${by}.crt`, '-keyfile', `${by}.key`, ...(start ? ['-startdate', start] : []), ...(end ? ['-enddate', end] : []));
    return new X509Certificate(readFileSync(path(`${name}.crt`)));
  };
  issue('responder', 'Test Status Responder', { profile: 'responder', key: ['ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1'] });
  issue('timestamp', 'Test Timestamp Authority', { profile: 'timestamp' });
  const stamp = (signature: Buffer, who: string) => {
    openssl('ts', '-query', '-digest', createHash('sha256').update(signature).digest('hex'), '-sha256', '-cert', '-out', 'stamp.tsq');
    openssl('ts', '-reply', '-config', 'ca.cnf', '-section', 'tsa', '-queryfile', 'stamp.tsq', '-signer', `${who}.crt`, '-inkey', `${who}.key`, '-token_out', '-out', 'stamp.tst');
    return readFileSync(path('stamp.tst'));
  };
  /** The container that a PAdES tool puts into the file: a CAdES signature with a timestamp over it. */
  const sign = (content: Buffer, { who = 'partner', timestamp = 'timestamp', pss = false, cades = true, stampOver }: SignOptions = {}): Buffer => {
    writeFileSync(path('content.bin'), content);
    openssl('cms', '-sign', '-binary', '-nosmimecap', ...(cades ? ['-cades'] : []), '-md', 'sha256', '-in', 'content.bin', '-signer', `${who}.crt`, '-inkey', `${who}.key`, ...(pss ? ['-keyopt', 'rsa_padding_mode:pss'] : []), '-outform', 'DER', '-out', 'signature.der');
    const container = readFileSync(path('signature.der'));
    if (!timestamp) return container;
    const { read, children, value, whole } = der;
    const [type, body] = children(read(container, 0)), signedData = children(children(body!)[0]!), infos = signedData.at(-1)!, info = children(children(infos)[0]!);
    const attribute = der.seq(der.oid('1.2.840.113549.1.9.16.2.14'), der.set(stamp(stampOver ?? Buffer.from(value(info.at(-1)!)), timestamp)));
    return der.seq(whole(type!), der.tlv(0xa0, der.seq(...signedData.slice(0, -1).map(whole), der.set(der.seq(...info.map(whole), der.tlv(0xa1, attribute))))));
  };
  return {
    ca, stranger, issue, sign, provider,
    certificate: (name: string) => readFileSync(path(`${name}.crt`), 'utf8'),
    revoke: (name: string) => { openssl('ca', '-config', 'ca.cnf', '-revoke', `${name}.crt`); },
    async stop() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); if (existsSync(directory)) rmSync(directory, { recursive: true }); },
  };
}
