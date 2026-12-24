import { afterAll, beforeAll, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { layoutAuditReport, ReportTextError, type AuditReportPdfInput } from '../src/modules/reporting/audit-report-pdf.js';
import { addPdfSignatureField } from '../src/platform/pdf-signature-field.js';
import { checkReportSignature, readCertificate, signingCertificateProblem } from '../src/platform/report-signature-check.js';
import { embedPdfContainer, reportSigningDer, verifyReportSignature } from '../src/platform/report-signing.js';
import { requireOnlySignatureAdded } from '../src/platform/signed-pdf-changes.js';
import { startSigningProvider } from './signing-provider.js';

const crc = (bytes: Buffer) => { const out = Buffer.alloc(4); out.writeUInt32BE(Bun.hash.crc32(bytes)); return out; };
const chunk = (type: string, body: Buffer) => { const length = Buffer.alloc(4); length.writeUInt32BE(body.length); const named = Buffer.concat([Buffer.from(type), body]); return Buffer.concat([length, named, crc(named)]); };
const png = (width: number, height: number) => {
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header.set([8, 6], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((width * 4 + 1) * height, 0))), chunk('IEND', Buffer.alloc(0))]);
};
const input: AuditReportPdfInput = {
  engagementId: '11111111-1111-4111-8111-111111111111', clientName: 'Gulf Trading WLL', firmName: 'Test Audit Firm', periodStart: '2026-01-01', periodEnd: '2026-12-31', version: 1,
  opinionType: 'UNMODIFIED', basisOfOpinion: 'The evidence supports the statements.', materialityAssessmentId: '22222222-2222-4222-8222-222222222222',
};
const report = layoutAuditReport({ ...input, signature: { reportDate: '2027-02-20', partnerName: 'Pat Partner', registryNumber: 'TEST-1', signaturePng: png(60, 30), sealPng: png(60, 60), method: 'CERTIFICATE' } });
const field = (prepared: Uint8Array = report.bytes) => addPdfSignatureField(prepared, { signingTime: new Date(), signerName: 'Pat Partner', reason: 'Audit report', location: 'Doha', subFilter: 'ETSI.CAdES.detached' });

let provider: Awaited<ReturnType<typeof startSigningProvider>>;
beforeAll(async () => {
  provider = await startSigningProvider(reportSigningDer);
  provider.issue('partner', 'Pat Partner');
}, 60_000);
afterAll(() => provider.stop());
type Options = Parameters<typeof provider.sign>[1];
const signed = (options?: Options, prepared = field()) => embedPdfContainer(prepared, content => provider.sign(content, options));
const check = (file: Uint8Array, who = 'partner', extra: Partial<Parameters<typeof checkReportSignature>[0]> = {}) =>
  checkReportSignature({ signed: file, certificate: readCertificate(provider.certificate(who)), authorities: [provider.ca], now: new Date(), ...extra });

test('[AC-30] a report signed with a provider certificate, a timestamp and a good status is accepted and stays readable', async () => {
  const file = signed();
  requireOnlySignatureAdded(report.bytes, file, report.occupied);
  const evidence = await check(file);
  expect(evidence).toMatchObject({ subject: 'CN=Pat Partner, O=Test Audit Firm, C=QA', timestampAuthority: 'CN=Test Timestamp Authority, O=Test Audit Firm, C=QA', certificateStatus: { source: 'OCSP' }, timestampStatus: { source: 'OCSP' } });
  expect(Math.abs(Date.parse(evidence.timestampAt) - Date.now())).toBeLessThan(60_000);
  expect(verifyReportSignature(file)).toMatchObject({ state: 'VALID', thumbprintSha256: evidence.thumbprintSha256 });
  // Other accepted key types, and the revocation list when the live answer is missing.
  provider.issue('curve', 'Casey Curve', { key: ['ec', '-pkeyopt', 'ec_paramgen_curve:secp384r1'] });
  const curve = signed({ who: 'curve' });
  expect((await check(curve, 'curve')).subject).toContain('Casey Curve');
  expect(verifyReportSignature(curve).state).toBe('VALID');
  const pss = signed({ pss: true });
  provider.provider.ocsp = false;
  try { expect((await check(pss)).certificateStatus.source).toBe('CRL'); } finally { provider.provider.ocsp = true; }
  expect(verifyReportSignature(pss).state).toBe('VALID');
}, 60_000);

test('[AC-30] a missing timestamp, another person, an unknown provider, an expired or a cancelled certificate is refused', async () => {
  const good = signed();
  await expect(check(report.bytes)).rejects.toThrow('no certificate signature');
  await expect(check(signed({ timestamp: null }))).rejects.toThrow('no trusted timestamp');
  await expect(check(signed({ cades: false }))).rejects.toThrow('malformed');
  await expect(check(signed(undefined, addPdfSignatureField(report.bytes, { signingTime: new Date(), signerName: 'Pat', reason: '', location: '' })))).rejects.toThrow('not in the PAdES format');
  await expect(check(good, 'partner', { authorities: [provider.stranger] })).rejects.toThrow('signing certificate is not from a certificate provider');
  provider.issue('other', 'Olga Other');
  await expect(check(good, 'other')).rejects.toThrow('another certificate than the one recorded');
  provider.issue('foreign', 'Foreign Timestamp', { profile: 'timestamp', by: 'stranger' });
  await expect(check(signed({ timestamp: 'foreign' }))).rejects.toThrow('timestamp is not from a certificate provider');
  await expect(check(signed({ stampOver: Buffer.from('another signature') }))).rejects.toThrow('timestamp belongs to another signature');
  await expect(check(good, 'partner', { now: new Date(Date.now() + 40 * 86_400_000) })).rejects.toThrow('not valid today');
  await expect(check(good, 'partner', { now: new Date(Date.now() - 600_000) })).rejects.toThrow();
  const changed = Buffer.from(good); changed[changed.indexOf('Gulf Trading')] ^= 1;
  await expect(check(changed)).rejects.toThrow('changed after it was signed');
  await expect(check(Buffer.concat([good, Buffer.from('\n%%EOF\n')]))).rejects.toThrow('does not cover the whole file');

  // No answer, or only an old list, is not a good answer.
  Object.assign(provider.provider, { ocsp: false, list: false });
  await expect(check(good)).rejects.toThrow('could not confirm');
  Object.assign(provider.provider, { list: true, staleList: true });
  await expect(check(good)).rejects.toThrow('could not confirm');
  Object.assign(provider.provider, { ocsp: true, staleList: false });
  provider.issue('silent', 'Sam Silent', { profile: 'silent' });
  await expect(check(signed({ who: 'silent' }), 'silent')).rejects.toThrow('could not confirm');

  const lost = signed({ who: 'other' });
  await check(lost, 'other');
  provider.revoke('other');
  await expect(check(lost, 'other')).rejects.toThrow('cancelled by its provider');
  provider.provider.ocsp = false;
  try { await expect(check(lost, 'other')).rejects.toThrow('cancelled by its provider'); } finally { provider.provider.ocsp = true; }
}, 90_000);

test('a certificate that cannot belong to a signing Partner is refused before it is recorded', () => {
  const now = new Date();
  expect(signingCertificateProblem(readCertificate(provider.certificate('partner')), now)).toBeNull();
  expect(readCertificate(readCertificate(provider.certificate('partner')).raw.toString('base64')).serialNumber).toBe(readCertificate(provider.certificate('partner')).serialNumber);
  expect(signingCertificateProblem(provider.ca, now)).toContain('certificate authority');
  provider.issue('small', 'Short Key', { key: ['rsa:1024'] });
  expect(signingCertificateProblem(readCertificate(provider.certificate('small')), now)).toContain('at least 2048 bits');
  provider.issue('old', 'Old Certificate', { start: '20200101000000Z', end: '20210101000000Z' });
  expect(signingCertificateProblem(readCertificate(provider.certificate('old')), now)).toContain('valid 2020-01-01 to 2021-01-01');
  for (const text of ['', 'hello', provider.certificate('partner') + provider.certificate('ca')]) expect(() => readCertificate(text)).toThrow('Choose the file of one certificate');
}, 60_000);

test('only a signature field may be added to the report', () => {
  const prepared = field(), text = prepared.toString('latin1'), before = report.bytes.length;
  const added = (change: (update: string) => string) => {
    // Rebuilds the added part with correct offsets, so that only the change itself is judged.
    const update = change(text.slice(before)), objects = [...update.slice(0, update.lastIndexOf('xref\n', update.lastIndexOf('startxref') - 1)).matchAll(/(\d+) 0 obj\n[\s\S]*?\nendobj\n/g)];
    let body = '';
    const rows = objects.map(match => { const at = before + body.length; body += match[0]; return `${match[1]} 1\n${String(at).padStart(10, '0')} 00000 n\r\n`; });
    const trailer = /trailer\n[\s\S]*?>>\n/.exec(update.slice(update.lastIndexOf('trailer')))![0];
    return Buffer.concat([report.bytes, Buffer.from(`${body}xref\n${rows.join('')}${trailer}startxref\n${before + body.length}\n%%EOF\n`, 'latin1')]);
  };
  const judge = (file: Uint8Array) => () => requireOnlySignatureAdded(report.bytes, file, report.occupied);
  judge(prepared)(); judge(added(update => update))();
  const CHANGED = 'changes more than the signature';
  expect(judge(report.bytes)).toThrow('not the downloaded copy');
  const edited = Buffer.from(prepared); edited[edited.indexOf('Gulf Trading')] ^= 1;
  expect(judge(edited)).toThrow('not the downloaded copy');
  // The page shows another text, another font, another page or an action.
  const content = Number(/\/Contents (\d+) 0 R/.exec(report.bytes.toString('latin1'))![1]);
  expect(judge(added(update => `${content} 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n${update}`))).toThrow(CHANGED);
  expect(judge(added(update => `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>\nendobj\n${update}`))).toThrow(CHANGED);
  expect(judge(added(update => `2 0 obj\n<< /Type /Pages /Kids [90 0 R] /Count 1 >>\nendobj\n${update}`))).toThrow(CHANGED);
  expect(judge(added(update => update.replace(/\/Contents \d+ 0 R/, '/Contents 91 0 R')))).toThrow(CHANGED);
  expect(judge(added(update => update.replace('/MediaBox [0 0 595 842]', '/MediaBox [0 0 595 400]')))).toThrow(CHANGED);
  expect(judge(added(update => update.replace('/AcroForm', '/OpenAction << /S /JavaScript >> /AcroForm')))).toThrow(CHANGED);
  expect(judge(added(update => update.replace('/AcroForm', '/Open#41ction << /S /JavaScript >> /AcroForm')))).toThrow(CHANGED);
  expect(judge(added(update => update.replace('/SigFlags 3', '/SigFlags 3 /XFA 92 0 R')))).toThrow(CHANGED);
  expect(judge(added(update => update.replace('/Subtype /Widget', '/Subtype /FreeText')))).toThrow(CHANGED);
  expect(judge(added(update => update.replace(/\/Annots \[(\d+ 0 R)/, '/Annots [$1 $1')))).toThrow(CHANGED);
  // Spacing and number notation do not matter; a visible signature may stand only on empty paper.
  judge(added(update => update.replace('/MediaBox [0 0 595 842]', '/MediaBox [ 0.0  0 595.00 842 ]')))();
  judge(added(update => update.replace('/Rect [0 0 0 0]', '/Rect [250 80 400 130]')))();
  expect(judge(added(update => update.replace('/Rect [0 0 0 0]', '/Rect [40 600 500 780]')))).toThrow('covers part of the report');
});

test('the report names the client, the period and the opinion, breaks long text over pages and refuses text it cannot show', () => {
  const text = (value: AuditReportPdfInput) => [...layoutAuditReport(value).bytes.toString('latin1').matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(match => match[1]!.replace(/\\(.)/g, '$1')).join(' ');
  expect(text(input)).toContain('In our opinion, the financial statements of Gulf Trading WLL for the period ended 31 December 2026 present fairly, in all material respects,');
  expect(text(input)).not.toContain('Report date');
  expect(text({ ...input, opinionType: 'ADVERSE' })).toContain('do not present fairly');
  expect(text({ ...input, opinionType: 'QUALIFIED' })).toContain('except for the effects of the matter described in the Basis for Qualified Opinion');
  expect(text({ ...input, opinionType: 'DISCLAIMER' })).toContain('We do not express an opinion on the financial statements of Gulf Trading WLL');
  const long = text({ ...input, basisOfOpinion: Array.from({ length: 300 }, (_, i) => `Line ${i}.`).join('\n') });
  for (const wanted of ['Line 0.', 'Line 299.', 'Page 1 of 7', 'Page 7 of 7']) expect(long).toContain(wanted);
  const tail = layoutAuditReport(input).bytes; expect(tail.equals(layoutAuditReport(input).bytes)).toBe(true);
  expect(text({ ...input, clientName: 'Café “Doha” – WLL' })).toContain('Caf\xe9 \x93Doha\x94 \x96 WLL');
  expect(() => layoutAuditReport({ ...input, clientName: 'شركة' })).toThrow(ReportTextError);
});
