import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { decodePng } from '../../platform/png.js';

/**
 * The audit report as a deterministic PDF. The Partner's opinion is recorded with the unsigned report, which a quality
 * reviewer reads; signing adds the date and the signature block and nothing else. The opinion wording follows the
 * source's AuditDeliverableService.OpinionSections. The file keeps a classic cross-reference table so that a
 * certificate signature can be added to it as an incremental update.
 */
export const AUDIT_REPORT_PDF_VERSION = 'auditspherejs.audit-report-pdf.v2';

export type ReportSignatureBlock = {
  reportDate: string;
  partnerName: string;
  registryNumber: string | null;
  signaturePng: Uint8Array;
  sealPng: Uint8Array;
  /** What makes the signature: a certificate in the file, a signed paper original, or the image alone. */
  method: 'CERTIFICATE' | 'PAPER_ORIGINAL' | 'IMAGE';
};
export type AuditReportPdfInput = {
  engagementId: string;
  clientName: string;
  firmName: string;
  periodStart: string;
  periodEnd: string;
  version: number;
  opinionType: 'UNMODIFIED' | 'QUALIFIED' | 'ADVERSE' | 'DISCLAIMER';
  basisOfOpinion: string;
  materialityAssessmentId: string;
  /** Set only on the signed report: the version a quality reviewer reads carries no date and no signature. */
  signature?: ReportSignatureBlock;
};
export type ReportBox = { page: number; left: number; bottom: number; right: number; top: number };

/** Recorded when the Partner adds no text of their own to an unmodified opinion; a note for the file, not for the report. */
export const UNMODIFIED_BASIS_NOTE = 'Unmodified audit opinion issued in accordance with ISA 700 based on cleared completion evidence.';

/** The report holds a character that its Latin font cannot show. */
export class ReportTextError extends Error {}

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const longDate = (iso: string) => DATE.format(new Date(`${iso}T00:00:00Z`));

const ISA = 'We conducted our audit in accordance with International Standards on Auditing. We believe that the audit evidence we have obtained is sufficient and appropriate to provide a basis for our';
const FAIRLY = 'the financial position and performance in accordance with the applicable financial reporting framework.';
const because = (type: string) => `Because of the significance of the matter described in the Basis for ${type} section of our report,`;

function opinionSections(input: AuditReportPdfInput): Array<[heading: string, ...paragraphs: string[]]> {
  const statements = `the financial statements of ${input.clientName} for the period ended ${longDate(input.periodEnd)}`;
  // The opinion screen records the area as an id; an engagement has one area today.
  const basis = input.basisOfOpinion.replace(/^\[FSLI [0-9a-f-]{36}\] ?/i, 'Focus area: General Audit.\n');
  switch (input.opinionType) {
    case 'QUALIFIED': return [
      ['Qualified Opinion', `In our opinion, except for the effects of the matter described in the Basis for Qualified Opinion section of our report, ${statements} present fairly, in all material respects, ${FAIRLY}`],
      ['Basis for Qualified Opinion', basis, `${ISA} qualified opinion.`]];
    case 'ADVERSE': return [
      ['Adverse Opinion', `In our opinion, because of the significance of the matter described in the Basis for Adverse Opinion section of our report, ${statements} do not present fairly ${FAIRLY}`],
      ['Basis for Adverse Opinion', basis]];
    case 'DISCLAIMER': return [
      ['Disclaimer of Opinion', `We do not express an opinion on ${statements}. ${because('Disclaimer of Opinion')} we have not been able to obtain sufficient appropriate audit evidence to provide a basis for an audit opinion.`],
      ['Basis for Disclaimer of Opinion', basis]];
    default: return [
      ['Opinion', `In our opinion, ${statements} present fairly, in all material respects, ${FAIRLY}`],
      ['Basis for Opinion', ...(basis === UNMODIFIED_BASIS_NOTE ? [] : [basis]), `${ISA} opinion.`]];
  }
}
const RESPONSIBILITIES = 'Management is responsible for the preparation of the financial statements. Our responsibility is to express an opinion on them based on our audit.';
const METHOD: Record<ReportSignatureBlock['method'], string> = {
  CERTIFICATE: 'The certificate signature of the Partner is part of this file. A PDF reader shows any later change.',
  PAPER_ORIGINAL: 'This file is a copy. The signed and stamped paper original is the legal copy.',
  IMAGE: 'Signed with the registered signature image and the firm seal.',
};

// --- Text in the standard Helvetica font -----------------------------------------------------------------------------

/** Widths of the printable ASCII characters in thousandths of the font size. */
const WIDTHS = ('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 '
  + '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 '
  + '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584').split(' ').map(Number);
/** The characters of the Windows Latin alphabet outside Latin-1 that people type into a report. */
const WINDOWS: Record<string, number> = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99 };

function winAnsi(text: string): string {
  let out = '';
  for (const character of text.normalize('NFC')) {
    const code = character.codePointAt(0)!;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out += character;
    else if (character in WINDOWS) out += String.fromCharCode(WINDOWS[character]!);
    else if (character === '\t' || /\s/.test(character)) out += ' ';
    else throw new ReportTextError(`The report cannot show the character "${character}". Write the report in Latin letters.`);
  }
  return out;
}
const escaped = (text: string) => text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
const width = (text: string, size: number) => [...text].reduce((sum, c) => sum + (WIDTHS[c.charCodeAt(0) - 32] ?? 600), 0) * size / 1000;

function wrap(paragraph: string, size: number, available: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of paragraph.split(' ').filter(Boolean)) {
    if (line && width(`${line} ${word}`, size) <= available) { line += ` ${word}`; continue; }
    if (line) lines.push(line);
    while (width(word, size) > available) {
      let count = word.length - 1;
      while (width(word.slice(0, count), size) > available) count--;
      lines.push(word.slice(0, count));
      word = word.slice(count);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

// --- Pages -----------------------------------------------------------------------------------------------------------

const PAGE = { width: 595, height: 842, left: 56, right: 539, top: 786, bottom: 72 };
const SIGNATURE = { width: 170, height: 60 }, SEAL = 90;

const n2 = (value: number) => String(Math.round(value * 100) / 100);
const fitted = (image: { width: number; height: number }, box: { width: number; height: number }) => {
  const scale = Math.min(box.width / image.width, box.height / image.height, 1);
  return { width: image.width * scale, height: image.height * scale };
};

/** The report and the boxes that its text and images fill, so nothing can later be laid over them. */
export function layoutAuditReport(input: AuditReportPdfInput): { bytes: Buffer; occupied: ReportBox[] } {
  const pages: string[][] = [[]], occupied: ReportBox[] = [];
  let y = PAGE.top;
  const newPage = () => { pages.push([]); y = PAGE.top; };
  const put = (text: string, size: number, bold: boolean, left: number, at: number) => {
    pages.at(-1)!.push(`BT /F${bold ? 2 : 1} ${size} Tf 1 0 0 1 ${n2(left)} ${n2(at)} Tm (${escaped(text)}) Tj ET`);
    occupied.push({ page: pages.length, left, bottom: at - size * 0.25, right: left + width(text, size) * (bold ? 1.1 : 1), top: at + size * 0.8 });
  };
  const write = (text: string, { size = 10, bold = false, before = 0 } = {}) => {
    y -= before;
    for (const source of text.split(/\r?\n/)) {
      const lines = wrap(winAnsi(source), size, (PAGE.right - PAGE.left) / (bold ? 1.1 : 1));
      if (!lines.length) y -= size * 0.6;
      for (const line of lines) {
        y -= size * 1.4;
        if (y < PAGE.bottom) { newPage(); y -= size * 1.4; }
        put(line, size, bold, PAGE.left, y);
      }
    }
  };
  /** Keeps a heading with the first lines under it. */
  const room = (needed: number) => { if (y - needed < PAGE.bottom) newPage(); };

  write("INDEPENDENT AUDITOR'S REPORT", { size: 14, bold: true });
  write(input.clientName, { size: 12, bold: true, before: 8 });
  write(`Financial statements for the period from ${longDate(input.periodStart)} to ${longDate(input.periodEnd)}`, { before: 2 });
  for (const [heading, ...paragraphs] of [...opinionSections(input), ['Responsibilities', RESPONSIBILITIES] as [string, string]]) {
    room(60);
    write(heading, { size: 11, bold: true, before: 14 });
    for (const paragraph of paragraphs) write(paragraph, { before: 4 });
  }

  const images: Array<{ width: number; height: number; rgb: Buffer }> = [];
  if (input.signature) {
    const { reportDate, partnerName, registryNumber, signaturePng, sealPng, method } = input.signature;
    room(200);
    y -= 14;
    const top = y;
    const place = (png: Uint8Array, box: { width: number; height: number }, left: number, above: number) => {
      const image = decodePng(png), size = fitted(image, box), bottom = above - size.height;
      images.push(image);
      pages.at(-1)!.push(`q ${n2(size.width)} 0 0 ${n2(size.height)} ${n2(left)} ${n2(bottom)} cm /Im${images.length} Do Q`);
      occupied.push({ page: pages.length, left, bottom, right: left + size.width, top: above });
      return size;
    };
    place(sealPng, { width: SEAL, height: SEAL }, PAGE.right - SEAL, top - 14);
    put('Official firm seal', 8, false, PAGE.right - SEAL, top - 10);
    write('Engagement Partner', { bold: true });
    y -= 6 + place(signaturePng, SIGNATURE, PAGE.left, y - 6).height;
    write(partnerName, { before: 2 });
    if (registryNumber) write(`Auditors' registry number ${registryNumber}`);
    write(input.firmName);
    write(`Report date: ${longDate(reportDate)}`);
    y = Math.min(y, top - 14 - SEAL);
    write(METHOD[method], { size: 8, before: 6 });
  }
  const reference = winAnsi(`Report version ${input.version}, engagement ${input.engagementId}`);
  pages.forEach((content, index) => {
    for (const [text, left] of [[reference, PAGE.left], [`Page ${index + 1} of ${pages.length}`, PAGE.right - 60]] as const) {
      content.push(`BT /F1 7 Tf 1 0 0 1 ${left} 40 Tm (${escaped(text)}) Tj ET`);
      occupied.push({ page: index + 1, left, bottom: 38, right: left + width(text, 7), top: 46 });
    }
  });
  return { bytes: file(input, pages, images), occupied };
}

/** Canonical audit report PDF bytes for one opinion version. */
export const renderAuditReportPdf = (input: AuditReportPdfInput): Buffer => layoutAuditReport(input).bytes;

function file(input: AuditReportPdfInput, pages: string[][], images: Array<{ width: number; height: number; rgb: Buffer }>): Buffer {
  const id = createHash('sha256').update(AUDIT_REPORT_PDF_VERSION).update(JSON.stringify({ ...input, signature: input.signature
    && { ...input.signature, signaturePng: digest(input.signature.signaturePng), sealPng: digest(input.signature.sealPng) } })).digest('hex');
  const stream = (dictionary: string, body: Buffer) => Buffer.concat([
    Buffer.from(`<< ${dictionary}/Length ${body.length} >>\nstream\n`, 'latin1'), body, Buffer.from('\nendstream', 'latin1')]);
  // 1 catalog, 2 page tree, 3 information, 4 and 5 fonts, then images, then a page and its content for each page.
  const firstPage = 6 + images.length;
  const xObjects = images.length ? ` /XObject << ${images.map((_, i) => `/Im${i + 1} ${6 + i} 0 R`).join(' ')} >>` : '';
  const objects: Array<string | Buffer> = [
    '<< /Type /Catalog /Pages 2 0 R /Lang (en) >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${firstPage + 2 * i} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    `<< /Title (${escaped(winAnsi(`Independent auditor's report - ${input.clientName}`))}) /Subject (${input.materialityAssessmentId}) /Producer (${AUDIT_REPORT_PDF_VERSION}) >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    ...images.map(image => stream(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode `, deflateSync(image.rgb))),
    ...pages.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${xObjects} >> /Contents ${firstPage + 2 * i + 1} 0 R >>`,
      stream('', Buffer.from(content.join('\n'), 'latin1')),
    ]),
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')], offsets: number[] = [];
  let length = parts[0]!.length;
  const add = (part: string | Buffer) => { const bytes = typeof part === 'string' ? Buffer.from(part, 'latin1') : part; parts.push(bytes); length += bytes.length; };
  objects.forEach((body, index) => { offsets.push(length); add(`${index + 1} 0 obj\n`); add(body); add('\nendobj\n'); });
  const xref = length;
  add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f\r\n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n\r\n`).join('')}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 3 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
