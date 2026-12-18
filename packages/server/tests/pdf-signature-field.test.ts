import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { addPdfSignatureField, PdfSignatureFieldError, signPdf } from '../src/platform/pdf-signature-field.js';
import { reportSigningDer as der, verifyReportSignature } from '../src/platform/report-signing.js';

const now = new Date('2026-12-18T10:00:00Z');

/** A classic-xref PDF with a nested page tree, built with exact offsets the way a renderer writes one. */
function classicPdf(options: { annots?: string; catalogExtra?: string; trailerExtra?: string } = {}): Buffer {
  const content = 'BT /F1 18 Tf 72 720 Td (Independent auditor\'s report) Tj ET';
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${options.catalogExtra ?? ''} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 2 >>',
    '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 7 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 6 0 R >> >> /Contents 5 0 R${options.annots ?? ''} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 612 792] /Resources << >> >>',
    '<< /Producer (Report \\(test\\) renderer) >>',
  ];
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f\r\n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n\r\n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 8 0 R /ID [<00112233445566778899AABBCCDDEEFF>\n<00112233445566778899AABBCCDDEEFF>]${options.trailerExtra ?? ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function credential(): { certificate: X509Certificate; privateKey: KeyObject } {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const algorithm = der.seq(der.oid('1.2.840.113549.1.1.11'), der.null());
  const name = der.seq(der.set(der.seq(der.oid('2.5.4.3'), der.tlv(0x0c, Buffer.from('Report Signing Partner')))));
  const tbs = der.seq(der.tlv(0xa0, der.int(2)), der.int(7), algorithm, name,
    der.seq(der.time(new Date('2026-01-01T00:00:00Z')), der.time(new Date('2027-12-31T00:00:00Z'))), name,
    keys.publicKey.export({ type: 'spki', format: 'der' }));
  const certificate = new X509Certificate(der.seq(tbs, algorithm, der.tlv(0x03, Buffer.concat([Buffer.from([0]), sign('sha256', tbs, keys.privateKey)]))));
  return { certificate, privateKey: keys.privateKey };
}

const meta = { signingTime: now, signerName: 'Aisha Al-Kuwari', reason: 'Independent auditor\'s report — 2026', location: 'Doha, Qatar' };

test('[AC-30] a rendered report gains an invisible locked signature field as an incremental update and verifies', async () => {
  const original = classicPdf({ annots: ' /Annots [ ]' });
  const prepared = addPdfSignatureField(original, meta);
  assert.deepEqual(prepared.subarray(0, original.length), original, 'the rendered bytes are kept unchanged ahead of the update');
  const update = prepared.subarray(original.length).toString('latin1');
  assert.match(update, /^1 0 obj\n<< \/Type \/Catalog \/Pages 2 0 R \/AcroForm 11 0 R >>/);
  assert.match(update, /4 0 obj\n<< \/Type \/Page .*\/Annots \[10 0 R +\]/);
  assert.match(update, /9 0 obj\n<< \/Type \/Sig \/Filter \/Adobe\.PPKLite \/SubFilter \/adbe\.pkcs7\.detached \/ByteRange \[0 0 0 0\] +\/Contents <0{32768}> \/M \(D:20261218100000Z\)/);
  assert.match(update, /10 0 obj\n<< \/Type \/Annot \/Subtype \/Widget \/FT \/Sig .*\/F 132 \/V 9 0 R \/P 4 0 R >>/);
  assert.match(update, /11 0 obj\n<< \/Fields \[10 0 R\] \/SigFlags 3 >>/);
  assert.match(update, new RegExp(`trailer\\n<< /Size 12 /Root 1 0 R /Prev ${/startxref\n(\d+)/.exec(original.toString('latin1'))![1]} /Info 8 0 R /ID \\[<00112233445566778899AABBCCDDEEFF>\\n<00112233445566778899AABBCCDDEEFF>\\] >>`));

  const signer = credential();
  const signed = signPdf(original, signer, meta);
  const verified = verifyReportSignature(signed);
  assert.deepEqual([verified.state, verified.subject], ['VALID', 'CN=Report Signing Partner']);

  // An independent reader still opens both pages and sees one signature widget on the first.
  const loading = getDocument({ data: new Uint8Array(signed), stopAtErrors: true, enableXfa: false, useSystemFonts: false, verbosity: 0 });
  const document = await loading.promise;
  try {
    assert.equal(document.numPages, 2);
    const annotations = await (await document.getPage(1)).getAnnotations();
    assert.deepEqual(annotations.map((a: { fieldType?: string; fieldName?: string }) => [a.fieldType, a.fieldName]), [['Sig', 'Signature1']]);
    assert.equal((await (await document.getPage(2)).getAnnotations()).length, 0);
  } finally {
    await loading.destroy();
  }

  // Any later byte change, or a further update after signing, no longer verifies.
  const changed = Buffer.from(signed);
  changed[changed.indexOf('auditor') + 2] ^= 0x20;
  assert.equal(verifyReportSignature(changed).state, 'ALTERED');
  assert.equal(verifyReportSignature(Buffer.concat([signed, Buffer.from('\n% later\n')])).state, 'ALTERED');
});

test('[AC-30] the signature field is added without annotations, and unsupported layouts are refused rather than rewritten', () => {
  const plain = addPdfSignatureField(classicPdf(), meta).toString('latin1');
  assert.match(plain, /4 0 obj\n<< \/Type \/Page .*\/Contents 5 0 R \/Annots \[10 0 R\] >>/);
  assert.equal(verifyReportSignature(signPdf(classicPdf(), credential(), meta)).state, 'VALID');
  const refused = (pdf: Buffer, message: RegExp) => assert.throws(() => addPdfSignatureField(pdf, meta), (e: unknown) => e instanceof PdfSignatureFieldError && message.test(e.message));
  refused(Buffer.from('not a pdf'), /not a PDF/);
  refused(classicPdf({ catalogExtra: ' /AcroForm << /Fields [] >>' }), /already has a form/);
  refused(classicPdf({ annots: ' /Annots 6 0 R' }), /separate object/);
  refused(classicPdf({ trailerExtra: ' /XRefStm 9' }), /cross-reference stream/);
  refused(Buffer.from(classicPdf().toString('latin1').replace(/startxref\n\d+/, 'startxref\n12'), 'latin1'), /cross-reference stream/);
  refused(Buffer.from(classicPdf().toString('latin1').replace(/\nstartxref[\s\S]*$/, '\n'), 'latin1'), /no cross-reference position/);
  refused(signPdf(classicPdf(), credential(), meta), /already carries a signature/);
  assert.throws(() => addPdfSignatureField(classicPdf(), { ...meta, contentsBytes: 16 }), /too small/);
});
