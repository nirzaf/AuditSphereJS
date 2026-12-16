import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { renderTrustedPdf, PdfRenderError } from '../../platform/pdf-renderer.js';

const text = z.string().max(8192);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const decimal = z.string().regex(/^-?\d{1,22}(?:\.\d{1,6})?$/).nullable();
const disclosure = z.object({ state: z.enum(['NOT_SUPPLIED', 'PREPARER_SUPPLIED_UNREVIEWED', 'PREPARER_MARKED_NOT_APPLICABLE_UNREVIEWED']),
  text: text.nullable(), rationale: text.nullable() });
const draft = z.object({
  status: z.enum(['UNAPPROVED_DRAFT', 'CANDIDATE']), canPin: z.literal(false), displayDecimals: z.literal(0),
  header: z.object({ entity: text, framework: text, currency: text, currentPeriodEnd: z.iso.date(), priorPeriodEnd: z.iso.date().nullable(),
    reference: z.string().regex(/^FSP-[A-F0-9]{8}-\d{4}-\d\d-\d\d$/) }),
  manifest: z.object({ packageId: z.uuid(), calculationHash: hash, layoutVersionId: z.uuid(), layoutHash: hash,
    comparativePackageId: z.uuid().nullable(), comparativeCalculationHash: hash.nullable(), noteSourceManifestHash: hash,
    comparativeBasis: z.string().min(1).max(100).optional(),
    comparativeEvidenceReference: z.string().min(1).max(2000).optional(),
    builderVersion: text, displayPolicy: text }),
  statements: z.array(z.object({ code: text, title: text, rows: z.array(z.object({
    kind: z.enum(['HEADING', 'LINE', 'SUBTOTAL', 'TOTAL']), label: text, depth: z.number().int().nonnegative(),
    noteReference: text.nullable(), current: decimal, prior: decimal })).min(1).max(500) })).min(1).max(5),
  notes: z.array(z.object({ number: z.number().int().positive(), code: text, current: disclosure, comparative: disclosure,
    amounts: z.array(z.object({ faceDestinationCode: text, label: text, statementSection: text, currency: text, current: decimal,
      comparative: decimal, currentEvidenceReference: text.nullable(), comparativeEvidenceReference: text.nullable() })).max(500) })).max(1200),
  checks: z.array(z.object({ code: text, passed: z.boolean(), detail: text })).min(1).max(50),
  warnings: z.array(z.object({ code: text, detail: text })).max(200),
});
const digest = (input: string | Uint8Array) => createHash('sha256').update(input).digest('hex');
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
export const longDate = (iso: string) => date.format(new Date(iso));

export function statementAmount(value: string | null) {
  if (value === null) return 'Not available';
  const units = BigInt(Decimal6.fromInput(value).toFixed(0));
  if (!units) return '–';
  const digits = (units < 0n ? -units : units).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return units < 0n ? '(' + digits + ')' : digits;
}

export type Identity = { snapshotHash: string; layoutHash: string; packageCalculationHash: string; packageId: string; layoutId: string; sourceHash: string;
  periodId: string; bookId: string | null; basis: string; periodStart: string; taxonomyVersion: string;
  templateVersion: string; calculationEngineVersion: string };

const draftBanner = 'UNAPPROVED PRESENTATION DRAFT — not reviewed, not sealed, not for issue';

export function verifiedDraft(snapshot: Uint8Array, identity: Identity) {
  if (!snapshot.length || snapshot.length > 8 * 1024 * 1024 || digest(snapshot) !== identity.snapshotHash) throw new PdfRenderError();
  const parsed = draft.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot)));
  if (!parsed.success) throw new PdfRenderError();
  const { header: h, manifest: m, statements, notes, warnings, checks } = parsed.data;
  if (m.calculationHash !== identity.packageCalculationHash || m.layoutHash !== identity.layoutHash ||
      m.packageId !== identity.packageId || m.layoutVersionId !== identity.layoutId || m.noteSourceManifestHash !== identity.sourceHash ||
    !!h.priorPeriodEnd !== !!m.comparativePackageId || !!m.comparativePackageId !== !!m.comparativeCalculationHash) throw new PdfRenderError();
  if (!!m.comparativeBasis !== !!m.comparativeEvidenceReference || (m.comparativeBasis && !m.comparativePackageId))
    throw new PdfRenderError();
  const candidate = parsed.data.status === 'CANDIDATE';
  if (candidate && parsed.data.checks.some(check => !check.passed)) throw new PdfRenderError();
  const banner = candidate ? 'SIGNING CANDIDATE — awaiting formal decisions; not approved' : draftBanner;
  const basis = [
    'Status: ' + parsed.data.status + ' — ' + banner, 'Package: ' + m.packageId + ' · calculation hash ' + m.calculationHash,
    'Statement layout: ' + m.layoutVersionId + ' · layout hash ' + m.layoutHash,
    m.comparativePackageId ? 'Comparative package: ' + m.comparativePackageId + ' · calculation hash ' + m.comparativeCalculationHash :
      'Comparative package: none supplied', 'Note source manifest: ' + m.noteSourceManifestHash,
    'Source context: period ' + identity.periodId + ' · book ' + (identity.bookId ?? 'not linked') + ' · basis ' + identity.basis,
    'Policy inputs: framework ' + h.framework + ' · taxonomy ' + identity.taxonomyVersion + ' · template ' + identity.templateVersion +
      ' · engine ' + identity.calculationEngineVersion,
    'Reporting period: ' + identity.periodStart + ' to ' + h.currentPeriodEnd + ' · currency ' + h.currency,
    // Preserve the original bytes for earlier comparative snapshots without these fields.
    ...(m.comparativeBasis ? ['Comparative basis: ' + m.comparativeBasis + ' · evidence ' + m.comparativeEvidenceReference]
      : m.comparativePackageId ? [] : ['Comparative basis: none supplied']),
    'Presentation: ' + m.builderVersion + ' · ' + m.displayPolicy,
    'Notes and disclosures: ' + notes.length + ' logical note(s); supplied content remains unreviewed preparer input',
    'Framework: ' + h.framework + ' · currency ' + h.currency + ' · reference ' + h.reference,
    ...warnings.map(w => (w.code === 'DISPLAY_ROUNDING' ? 'Rounding note: ' : 'Readiness note: ') + w.detail),
    ...checks.map(c => 'Check ' + c.code + ': ' + (c.passed ? 'PASS' : 'FAIL') + ' — ' + c.detail),
  ];
  return { ...parsed.data, basis, banner };
}

export function officeBasis(lines: string[]) {
  return lines.flatMap(line => line.startsWith('Notes and disclosures:') ? [line,
    'Note schedules include statement section and current/comparative period amounts; Excel retains exact source amounts as text beside display-rounded numbers'] : [line]);
}

// Only the worker renders. All user-controlled strings become escaped scalar template slots.
export async function renderStatementDraftPdf(snapshot: Uint8Array, identity: Identity) {
  const { header: h, statements, notes, basis, banner } = verifiedDraft(snapshot, identity);
  const data: Record<string, string> = {};
  let count = 0;
  const slot = (value: string) => {
    const key = 'v' + count++;
    data[key] = value;
    return '{{' + key + '}}';
  };
  const amount = (v: string | null) => '<td class="amount">' + slot(statementAmount(v)) + '</td>';
  const period = (value: z.infer<typeof disclosure>, label: string) => {
    const na = value.state === 'PREPARER_MARKED_NOT_APPLICABLE_UNREVIEWED';
    const state = na ? 'preparer-marked not applicable, unreviewed' :
      value.state === 'NOT_SUPPLIED' ? 'not supplied' : 'preparer-supplied, unreviewed';
    const body = na && value.rationale ? 'Preparer rationale: ' + value.rationale : value.text;
    return '<p><b>' + slot(label + ' · ' + state) + '</b></p>' + (body ? '<p dir="auto">' + slot(body) + '</p>' : '');
  };
  const current = longDate(h.currentPeriodEnd), prior = h.priorPeriodEnd && longDate(h.priorPeriodEnd);
  let html = `<!doctype html><html lang="en"><meta charset="utf-8"><style>
    @page {size:A4;margin:18mm 20mm;
      @top-center {content:"${banner}";font:bold 8pt Arial,sans-serif}
      @bottom-center {content:"${h.reference} · Page " counter(page) " of " counter(pages);font:9pt Arial,sans-serif}
    }
    body{margin:0;font:9pt/1.35 Arial,sans-serif;color:#182230;overflow-wrap:anywhere}
    h1{font-size:13pt;margin:0}h2{font-size:11pt;margin:10pt 0 6pt}h3{font-size:10pt;margin-bottom:4pt}
    h1,h2,h3{break-after:avoid}section{break-before:page}p{margin:2pt 0;white-space:pre-wrap}
    table{width:100%;table-layout:fixed;border-collapse:collapse}tr{break-inside:avoid}
    th,td{text-align:left;vertical-align:top;padding:3pt 2pt}th{border-bottom:.75pt solid;font-size:7.5pt}
    .amount,.note{text-align:right;font-variant-numeric:tabular-nums}.amount{font-size:8pt}
    .HEADING,.SUBTOTAL,.TOTAL{font-weight:bold}.SUBTOTAL,.TOTAL{border-top:.5pt solid}.TOTAL{border-bottom:1.5pt solid}
    .schedule{font-size:8pt}.schedule th,.reference{font-size:7pt}.basis{font-size:7.5pt;break-before:page}.basis p{break-inside:avoid}
    </style><body><h1 dir="auto">${slot(h.entity)}</h1><p>${slot('Framework ' + h.framework + ' · amounts in ' + h.currency + ' · presented in whole units')}</p>`;
  for (const [i, statement] of statements.entries()) {
    const prefix = ['PROFIT_OR_LOSS', 'CASH_FLOWS', 'CHANGES_IN_EQUITY'].includes(statement.code) ? 'Year ended ' : 'As at ';
    html += (i ? '<section>' : '') + '<h2>' + slot(statement.title) + '</h2>' +
      '<table><colgroup><col style="width:55%"><col style="width:7%"><col style="width:19%"><col style="width:19%"></colgroup>' +
      '<thead><tr><th></th><th class="note">Note</th><th class="amount">' + slot(prefix + current) +
      '</th><th class="amount">' + slot(prior ? prefix + prior : 'Prior period not supplied') + '</th></tr></thead><tbody>';
    for (const row of statement.rows) {
      html += '<tr class="' + row.kind + '"><td dir="auto" style="padding-left:' + Math.min(row.depth * 4, 48) + 'mm">' +
        slot(row.label) + '</td><td class="note">' + slot(row.noteReference ?? '') + '</td>' +
        (row.kind === 'HEADING' ? '<td></td><td></td>' : amount(row.current) + amount(row.prior)) + '</tr>';
    }
    html += '</tbody></table>' + (i ? '</section>' : '');
  }
  html += '<section><h2>Notes and disclosures</h2>';
  if (!notes.length) html += '<p>No package note disclosures or note schedules were supplied.</p>';
  for (const n of notes) {
    html += '<h3>' + slot('Note ' + n.number + ' · ' + n.code) + '</h3>' + period(n.current, 'Current period ending ' + current) +
      period(n.comparative, prior ? 'Comparative period ending ' + prior : 'Comparative period not supplied');
    if (!n.amounts.length) { html += '<p><i>No numeric note schedule was supplied for this note.</i></p>'; continue; }
    html += '<table class="schedule"><colgroup><col style="width:34%"><col style="width:17%"><col style="width:10%"><col><col></colgroup>' +
      '<thead><tr><th>Face line</th><th>Statement section</th><th>Currency</th><th class="amount">Current amount</th>' +
      '<th class="amount">Comparative amount</th></tr></thead><tbody>';
    for (const a of n.amounts) html += '<tr><td>' + slot(a.faceDestinationCode + ' · ' + a.label) + '</td><td>' +
      slot(a.statementSection) + '</td><td>' + slot(a.currency) + '</td>' + amount(a.current) + amount(a.comparative) + '</tr>';
    html += '</tbody></table>';
    for (const a of n.amounts) {
      for (const [label, ref] of [['current', a.currentEvidenceReference], ['comparative', a.comparativeEvidenceReference]])
        if (ref) html += '<p class="reference">' + slot('Preparer reference (' + a.faceDestinationCode + ' · ' + label +
          ' period; not independently verified): ' + ref) + '</p>';
    }
  }
  html += '</section><div class="basis"><h2>Basis of this presentation</h2>' +
    basis.map(line => '<p>' + slot(line) + '</p>').join('') + '</div></body></html>';
  const artifact = await renderTrustedPdf({ template: { id: 'statement-draft', version: 1, html, sha256: digest(html) }, data });
  return normalizeStatementPdf(artifact);
}

export function normalizeStatementPdf(artifact: Awaited<ReturnType<typeof renderTrustedPdf>>) {
  // Normalize only Chromium's document-info dictionary, preserving all byte offsets and stream contents.
  const bytes = artifact.bytes;
  const prefix = bytes.subarray(0, 1024).toString('latin1');
  const end = prefix.indexOf('endobj');
  if (end < 0 || !prefix.slice(0, end).includes('/Creator (Chromium)') || prefix.slice(0, end).includes('stream'))
    throw new PdfRenderError('Unexpected statement PDF metadata.');
  const info = prefix.slice(0, end);
  for (const field of ['CreationDate', 'ModDate']) {
    const start = info.indexOf('/' + field + ' (D:');
    const offset = start + field.length + 5;
    if (start < 0 || !/^\d{14}\+00'00'\)/.test(info.slice(offset))) throw new PdfRenderError('Unexpected PDF timestamp.');
    bytes.write('20000101000000', offset, 'ascii');
  }
  return { ...artifact, sha256: digest(bytes) };
}
