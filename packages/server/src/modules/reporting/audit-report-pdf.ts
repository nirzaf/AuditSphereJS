import { createHash } from 'node:crypto';

/**
 * Deterministic one-page PDF rendering of the recorded audit report (schema audit-report.v1).
 * This is the unsigned report bytes bound to the AuditOpinionRecord; certificate signing adds
 * its signature field as an incremental update through platform/pdf-signature-field.ts.
 * The renderer is intentionally small and dependency-free: it writes a classic cross-reference
 * table so the existing PDF signature field helper can append its signature update.
 */
export const AUDIT_REPORT_PDF_VERSION = 'auditspherejs.audit-report-pdf.v1';

export type AuditReportPdfInput = {
  firmId: string;
  clientId: string;
  engagementId: string;
  serviceRoute: string;
  version: number;
  opinionType: 'UNMODIFIED' | 'QUALIFIED' | 'ADVERSE' | 'DISCLAIMER';
  basisOfOpinion: string;
  materialityAssessmentId: string;
  /** Set only on the signed report: the unsigned version a quality reviewer reads carries no date. */
  reportDate?: string;
};

const REPORT_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const OPINION_LABELS: Record<AuditReportPdfInput['opinionType'], string> = {
  UNMODIFIED: 'Unmodified (clean) opinion',
  QUALIFIED: 'Qualified opinion',
  ADVERSE: 'Adverse opinion',
  DISCLAIMER: 'Disclaimer of opinion',
};

function pdfText(value: string): string {
  // Keep the classic Type1 Helvetica/WinAnsi subset to printable ASCII: any other code point
  // is shown as a question mark rather than silently claiming a glyph we cannot encode.
  const ascii = value.replace(/[^\x20-\x7e]/g, '?');
  return ascii.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function wrap(text: string, width = 92): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let current = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (current.length === 0) current = word;
      else if (current.length + 1 + word.length <= width) current += ' ' + word;
      else { out.push(current); current = word; }
    }
    out.push(current);
  }
  return out.length ? out : [''];
}

/** Canonical, deterministic audit report PDF bytes for one opinion version. */
export function renderAuditReportPdf(input: AuditReportPdfInput): Buffer {
  const header = `INDEPENDENT AUDITOR'S REPORT - ${OPINION_LABELS[input.opinionType]}`;
  const body = [
    'Opinion',
    ...wrap(OPINION_LABELS[input.opinionType].toUpperCase()),
    '',
    'Basis for Opinion',
    ...wrap(input.basisOfOpinion),
    '',
    `Engagement: ${input.engagementId}`,
    `Client: ${input.clientId}`,
    `Firm: ${input.firmId}`,
    `Service route: ${input.serviceRoute}`,
    `Report version: ${input.version}`,
    `Materiality assessment: ${input.materialityAssessmentId}`,
    'Report schema: audit-report.v1',
    `PDF renderer: ${AUDIT_REPORT_PDF_VERSION}`,
    ...(input.reportDate ? ['', `Report date: ${REPORT_DATE.format(new Date(input.reportDate))}`] : []),
  ];
  const all = [header, ...body];
  // 10pt Helvetica on A4: 92 columns fit the text frame, and at most 70 lines fit on one page.
  const font = all.length > 62 ? 9 : 10;
  const leading = font + 3;
  const top = 806;
  const content = ['BT', `/F1 ${font} Tf`, `${leading} TL`, `1 0 0 1 56 ${top} Tm`,
    ...all.map((line, index) => `${index === 0 ? '' : 'T* '}(${pdfText(line)}) Tj`),
    'ET',
  ].join('\n');
  const contentBytes = Buffer.from(content, 'latin1');
  const id = createHash('sha256').update(JSON.stringify(input), 'utf8').digest('hex');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${contentBytes.byteLength} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Title (${pdfText(header)}) /Producer (AuditSphereJS audit report renderer) >>`,
  ];
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((bodyText, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${bodyText}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f\r\n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n\r\n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
