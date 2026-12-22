import { renderStatementDocx } from '../src/modules/reporting/statement-docx.js';
import { renderStatementXlsx } from '../src/modules/reporting/statement-xlsx.js';
import { unzip } from '../src/platform/docx.js';
import ExcelJS from 'exceljs';
import { primaryStatements } from '../src/modules/reporting/primary-statements.js';
import { layoutLines } from '../src/modules/reporting/statement-layout.js';
import { cashStatement } from '../src/modules/reporting/statement-cash.js';
import { candidateContent } from '../src/modules/reporting/statement-readiness.js';
import primary from './fixtures/primary-statements.json' with { type: 'json' };
import supplementary from './fixtures/supplementary-statements.json' with { type: 'json' };
import { renderStatementDraftPdf } from '../src/modules/reporting/statement-pdf.js';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { textFromPdf } from './pdf-text.js';
import { renderAndPublishPdf, renderTrustedPdf, type TrustedPdfTemplate } from '../src/platform/pdf-renderer.js';

const makeTemplate = (id: string, html: string): TrustedPdfTemplate => ({
  id,
  version: 1,
  html,
  sha256: createHash('sha256').update(html).digest('hex'),
});

test('approved quotation and multi-page report templates render with immutable provenance', async () => {
  const quoteTemplate = makeTemplate('quotation-v1', `<!doctype html><html><head><style>body{font-family:Arial,sans-serif}table{width:100%}</style></head><body><h1>Audit quotation</h1><p>Client: {{client}}</p><table><tr><td>Audit fee</td><td>{{fee}}</td></tr><tr><td>Payment terms</td><td>{{terms}}</td></tr></table></body></html>`);
  const quoteData = { client: '<Client & Associates>', fee: 'SAR 12,000.00', terms: '50% advance / 50% at release' };
  const quotation = await renderTrustedPdf({ template: quoteTemplate, data: quoteData });
  const quotationText = await textFromPdf(quotation.bytes);
  assert.match(quotation.bytes.subarray(0, 4).toString('ascii'), /^%PDF$/);
  assert.equal(quotation.pageCount, 1);
  assert.match(quotationText, /Client:/);
  assert.match(quotationText, /<Client & Associates>/, 'HTML metacharacters are rendered as literal text rather than active markup');
  assert.match(quotationText, /50% advance \/ 50% at release/);
  assert.equal(quotation.provenance.templateSha256, quoteTemplate.sha256);
  assert.equal(quotation.provenance.dataSha256, (await renderTrustedPdf({ template: quoteTemplate, data: { terms: quoteData.terms, fee: quoteData.fee, client: quoteData.client } })).provenance.dataSha256, 'canonical snapshot hash is independent of object insertion order');

  const sections = Array.from({ length: 4 }, (_unused, index) => `<section style="break-after:page"><h1>Report section ${index + 1}</h1><p>Audited statements and management commentary ${index + 1}</p></section>`).join('');
  const report = await renderTrustedPdf({ template: makeTemplate('auditor-report-fixture-v1', `<!doctype html><html><head><style>@page{size:A4;margin:20mm}body{font-family:Arial,sans-serif}section{min-height:250mm}</style></head><body>${sections}<h2>Final conclusion</h2></body></html>`), data: {} });
  const reportText = await textFromPdf(report.bytes);
  assert.ok(report.pageCount >= 4, `expected at least four pages, got ${report.pageCount}`);
  assert.match(reportText, /Report section 1/);
  assert.match(reportText, /Report section 4/);
  assert.match(reportText, /Final conclusion/);
  assert.match(report.sha256, /^[a-f0-9]{64}$/);
  assert.equal(report.sizeBytes, report.bytes.byteLength);
  assert.ok(report.provenance.chromiumVersion.length > 0);
});

test('injected metadata-service URLs are blocked before any request reaches the service', async () => {
  let hits = 0;
  const metadata = createServer((_request, response) => { hits++; response.end('should never be reached'); });
  await new Promise<void>(resolve => metadata.listen(0, '127.0.0.1', resolve));
  const address = metadata.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/metadata`;
  try {
    const artifact = await renderTrustedPdf({
      template: makeTemplate('resource-denial-fixture-v1', `<!doctype html><html><body><h1>Resource test</h1><img src="${url}" alt="metadata probe"></body></html>`),
      data: {},
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(artifact.blockedResourceCount >= 1, 'the browser resource route must deny the injected URL');
    assert.equal(hits, 0, 'the internal metadata listener must receive no connection');
    assert.match(await textFromPdf(artifact.bytes), /Resource test/);
  } finally {
    await new Promise<void>((resolve, reject) => metadata.close(error => error ? reject(error) : resolve()));
  }
});

test('a failed render cannot publish or mark a document version ready', async () => {
  let published = false;
  const template = makeTemplate('invalid-fixture-v1', '<html><body>{{missing}}</body></html>');
  await assert.rejects(renderAndPublishPdf({ template, data: {} }, async () => { published = true; }), /missing data/);
  assert.equal(published, false);
});

function statementFixture() {
  const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
  const snapshot = Buffer.from(JSON.stringify({
    status: 'UNAPPROVED_DRAFT', canPin: false, displayDecimals: 0,
    header: { entity: 'Example & Co <synthetic>', framework: 'IFRS', currency: 'QAR',
      currentPeriodEnd: '2025-12-31', priorPeriodEnd: '2024-12-31', reference: 'FSP-00000000-2025-12-31' },
    manifest: { packageId: id(1), calculationHash: 'a'.repeat(64), layoutVersionId: id(2), layoutHash: 'b'.repeat(64),
      comparativeBasis: 'AS_REPORTED', comparativeEvidenceReference: 'Prior signed report',
      comparativePackageId: id(3), comparativeCalculationHash: 'c'.repeat(64), noteSourceManifestHash: 'd'.repeat(64),
      builderVersion: 'auditspherejs.statement-draft.v1', displayPolicy: 'Whole units' },
    statements: [...primary.statements, ...supplementary.paired.statements], notes: primary.presentedNotes,
    checks: supplementary.paired.checks, warnings: supplementary.paired.warnings,
  }));
  const identity = { snapshotHash: createHash('sha256').update(snapshot).digest('hex'), packageId: id(1),
    layoutId: id(2), layoutHash: 'b'.repeat(64), packageCalculationHash: 'a'.repeat(64), sourceHash: 'd'.repeat(64), periodId: id(4), bookId: null, basis: 'Accrual', periodStart: '2025-01-01',
    taxonomyVersion: 'IFRS', templateVersion: 'v1', calculationEngineVersion: 'auditsphere.fs-engine.v1' };
  return { id, snapshot, identity };
}

test('[AC-28] statement PDF preserves saved values, references, warnings and an unapproved banner on each page', async () => {
  const { id, snapshot, identity } = statementFixture();
  await assert.rejects(renderStatementDraftPdf(snapshot, { ...identity, snapshotHash: '0'.repeat(64) }));
  await assert.rejects(renderStatementDraftPdf(snapshot, { ...identity, packageId: id(5) }));
  await assert.rejects(renderStatementDraftPdf(snapshot, { ...identity, layoutHash: '0'.repeat(64) }));
  const pdf = await renderStatementDraftPdf(snapshot, identity);
  assert.equal(pdf.blockedResourceCount, 0);
  assert.equal(pdf.sha256, createHash('sha256').update(pdf.bytes).digest('hex'));
  assert.match(pdf.bytes.subarray(0, 180).toString('latin1'), /CreationDate \(D:20000101000000/);
  const repeated = await renderStatementDraftPdf(snapshot, identity);
  assert.equal(pdf.bytes.equals(repeated.bytes), true);
  assert.ok(pdf.pageCount >= 5);
  const text = (await textFromPdf(pdf.bytes)).replace(/\s+/g, ' ');
  assert.equal(text.match(/UNAPPROVED PRESENTATION DRAFT/g)?.length, pdf.pageCount + 1);
  assert.equal(text.match(/FSP-00000000-2025-12-31 · Page/g)?.length, pdf.pageCount);
  for (const expected of ['Example & Co <synthetic>', '70,406', '34,101', '31 December 2025', '31 December 2024',
    'Comparative basis: AS_REPORTED · evidence Prior signed report', 'synthetic-note-source', 'Notes and disclosures', 'Basis of this presentation', 'EQUITY_SOURCE_LINEAGE: FAIL',
    ...primary.statements.map(s => s.title), ...supplementary.paired.statements.map(s => s.title)])
    assert.ok(text.includes(expected), expected);

  const face = primaryStatements(layoutLines.parse(primary.layout), { balances: primary.current, currency: 'QAR', notes: primary.notes },
    { balances: primary.prior, currency: 'QAR', notes: [] });
  const resolved = (period: typeof supplementary.paired.current) => ({ ...period, cashFlowSourceApproved: true,
    cashFlowLines: period.cashFlowLines.map(line => ({ ...line, sourceResolved: true })) });
  const cash = cashStatement(resolved(supplementary.paired.current), resolved(supplementary.paired.prior));
  const original = { ...JSON.parse(snapshot.toString()), checks: [...face.checks,
    ...supplementary.paired.checks.filter(c => c.code.startsWith('EQUITY')), ...cash.checks],
    warnings: [...supplementary.paired.warnings.filter(w => w.code.startsWith('EQUITY')), ...cash.warnings] };
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  const draft = { id: id(6), snapshotHash: hash(Buffer.from(JSON.stringify(original))), actorId: id(7) };
  const { checks, warnings, unresolved } = candidateContent(draft, original, {
    decision: 'APPROVED', actorId: id(8), pinId: id(6), id: id(9), snapshotHash: draft.snapshotHash });
  assert.deepEqual(unresolved, []);
  const candidate = Buffer.from(JSON.stringify({ ...original, status: 'CANDIDATE', checks, warnings }));
  const invalid = Buffer.from(JSON.stringify({ ...original, status: 'CANDIDATE' }));
  await assert.rejects(renderStatementDraftPdf(invalid, { ...identity, snapshotHash: hash(invalid) }));
  const output = await renderStatementDraftPdf(candidate, { ...identity, snapshotHash: hash(candidate) });
  const body = (await textFromPdf(output.bytes)).replace(/\s+/g, ' ');
  assert.equal(body.match(/SIGNING CANDIDATE/g)?.length, output.pageCount + 1);
  assert.ok(body.includes('awaiting formal decisions') && body.includes('EQUITY_EVIDENCE_REVIEW: PASS'));
  assert.ok(!body.includes('UNAPPROVED PRESENTATION DRAFT') && !body.includes('APPROVED FINANCIAL STATEMENTS'));
});

test('[AC-48] large statement exports preserve all rows across PDF, DOCX and XLSX', { timeout: 45000 }, async () => {
  const { snapshot, identity } = statementFixture();
  const source: { statements: { code: string; title: string; rows: {
    kind: string; depth: number; label: string; noteReference: null; current: string; prior: string | null;
  }[] }[] } = JSON.parse(snapshot.toString());
  const displayed: [label: string, current: number, prior: number | null][] = [];
  source.statements.push({ code: 'SCHEDULE', title: 'Supporting schedule', rows: [] });
  for (const [index, statement] of source.statements.entries()) {
    statement.rows = Array.from({ length: 500 }, (_, row) => {
      const label = 'Ledger' + index + 'R' + String(row).padStart(3, '0');
      const position = index * 500 + row;
      const currentUnits = 1234 + position;
      const priorUnits = 25135 + position;
      const current = position % 11 === 0 ? '0.000000' : currentUnits + '.500000';
      const prior = position % 13 === 0 ? null : '-' + priorUnits + '.500000';
      // The approved source rounds .5 toward the even whole unit. Distinct values per label detect row and period swaps.
      displayed.push([label, current === '0.000000' ? 0 : currentUnits + currentUnits % 2,
        prior === null ? null : -(priorUnits + priorUnits % 2)]);
      return { kind: 'LINE', depth: 0, label, noteReference: null, current, prior };
    });
  }
  assert.equal(displayed.length, 2500);
  const bytes = Buffer.from(JSON.stringify(source));
  const input = { ...identity, snapshotHash: createHash('sha256').update(bytes).digest('hex') };
  const start = performance.now();
  const pdf = await renderStatementDraftPdf(bytes, input);
  const word = renderStatementDocx(bytes, input);
  const excel = renderStatementXlsx(bytes, input);
  console.log('AC-48 statement render', { rows: displayed.length, pages: pdf.pageCount, snapshot: bytes.length,
    pdf: pdf.bytes.length, docx: word.bytes.length, xlsx: excel.bytes.length, elapsedMs: Math.ceil(performance.now() - start) });
  for (const file of [pdf, word, excel]) {
    assert.equal(file.sha256, createHash('sha256').update(file.bytes).digest('hex'));
    assert.ok(file.bytes.length <= 20_000_000);
  }
  const text = (await textFromPdf(pdf.bytes)).replace(/\s+/g, ' ');
  const xml = unzip(word.bytes)?.get('word/document.xml')?.toString();
  assert.ok(xml);
  const format = (amount: number | null) => amount === null ? 'Not available' : amount === 0 ? '–'
    : amount < 0 ? '(' + Math.abs(amount).toLocaleString('en-US') + ')' : amount.toLocaleString('en-US');
  const expectedText = displayed.map(([label, current, prior]) => [label, format(current), format(prior)]);
  const pdfRows = Array.from(text.matchAll(/(Ledger\dR\d{3})\s+(Not available|[\d,()–]+)\s+(Not available|[\d,()–]+)/g),
    ([, label, current, prior]) => [label, current, prior]);
  assert.deepEqual(pdfRows, expectedText);
  const wordRows = Array.from(xml.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g), ([, row]) => {
    const values = Array.from(row.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g), ([, value]) => value);
    return [values[0], values[2], values[3]];
  }).filter(([label]) => /^Ledger\dR\d{3}$/.test(label ?? ''));
  assert.deepEqual(wordRows, expectedText);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(excel.bytes).buffer);
  for (const [i, [label, current, prior]] of displayed.entries()) {
    const row = workbook.worksheets[Math.floor(i / 500)].getRow(2 + i % 500);
    assert.equal(row.getCell(1).value, label);
    assert.equal(row.getCell(3).value, current);
    assert.equal(row.getCell(4).value, prior ?? 'Not available');
  }
  source.statements[0].rows.push(source.statements[0].rows[0]);
  const oversized = Buffer.from(JSON.stringify(source));
  const invalid = { ...identity, snapshotHash: createHash('sha256').update(oversized).digest('hex') };
  await assert.rejects(renderStatementDraftPdf(oversized, invalid));
  assert.throws(() => renderStatementDocx(oversized, invalid));
  assert.throws(() => renderStatementXlsx(oversized, invalid));
});

test('[AC-48] wide statement amounts remain exact in printable exports and worksheet source', { timeout: 45000 }, async () => {
  const { snapshot, identity } = statementFixture();
  const source = JSON.parse(snapshot.toString());
  source.statements = [{ code: 'POSITION', title: 'Statement of financial position', rows: [
    { kind: 'LINE', depth: 0, label: 'Fifteen digits', noteReference: null,
      current: '999999999999999.499999', prior: '-999999999999999.499999' },
    { kind: 'LINE', depth: 0, label: 'Wide amounts', noteReference: null,
      current: '9007199254740993.499999', prior: '-9007199254740993.499999' },
  ] }];
  const bytes = Buffer.from(JSON.stringify(source));
  const input = { ...identity, snapshotHash: createHash('sha256').update(bytes).digest('hex') };
  const pdf = await renderStatementDraftPdf(bytes, input);
  const pdfText = (await textFromPdf(pdf.bytes)).replace(/\s+/g, ' ');
  assert.ok(pdfText.includes('Wide amounts 9,007,199,254,740,993 (9,007,199,254,740,993)'));
  const word = renderStatementDocx(bytes, input);
  const wordXml = unzip(word.bytes)?.get('word/document.xml')?.toString();
  assert.ok(wordXml);
  const wideRow = Array.from(wordXml.matchAll(/<w:tr>([\s\S]*?)<\/w:tr>/g), ([, row]) => row)
    .find(row => row.includes('Wide amounts'));
  assert.ok(wideRow);
  assert.deepEqual(Array.from(wideRow.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g), ([, value]) => value),
    ['Wide amounts', '', '9,007,199,254,740,993', '(9,007,199,254,740,993)']);

  const xlsx = renderStatementXlsx(bytes, input);
  assert.equal(xlsx.provenance.renderer, 'auditspherejs.statement-xlsx.v1');
  const worksheet = unzip(xlsx.bytes)?.get('xl/worksheets/sheet1.xml')?.toString();
  assert.ok(worksheet);
  assert.match(worksheet, /<c r="C3" s="2"><v>9007199254740993<\/v><\/c>/);
  assert.match(worksheet, /<c r="D3" s="2"><v>-9007199254740993<\/v><\/c>/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(xlsx.bytes).buffer);
  const [sheet] = workbook.worksheets;
  assert.equal(sheet.getCell('C2').value, 999999999999999);
  assert.equal(sheet.getCell('D2').value, -999999999999999);
  // Evidence rather than a desired invariant: a numeric spreadsheet reader can lose digits beyond its precision.
  console.log('AC-48 statement workbook numeric read-back', { current: sheet.getCell('C3').value, prior: sheet.getCell('D3').value });
});
