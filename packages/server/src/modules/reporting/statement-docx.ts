import { createHash } from 'node:crypto';
import { packageWordDocument, xmlText } from '../../platform/docx.js';
import { type Identity, longDate, officeBasis, statementAmount, verifiedDraft } from './statement-pdf.js';

function paragraph(text: string, size: number, bold = false, before = 0, after = 80, cell?: { indent: number; right: boolean }) {
  const alignment = cell ? '<w:ind w:left="' + cell.indent + '"/><w:jc w:val="' + (cell.right ? 'right' : 'left') + '"/>' : '';
  return '<w:p><w:pPr><w:spacing w:before="' + before + '" w:after="' + after + '"/>' + alignment +
    '</w:pPr><w:r><w:rPr>' + (bold ? '<w:b/>' : '') + '<w:sz w:val="' + size +
    '"/></w:rPr><w:t xml:space="preserve">' + xmlText(text).replaceAll('\r', '&#13;') + '</w:t></w:r></w:p>';
}

export function renderStatementDocx(snapshot: Uint8Array, identity: Identity) {
  const { header, statements, notes, basis, banner } = verifiedDraft(snapshot, identity);
  const parts: string[] = [];
  let size = 0;
  function add(xml: string) {
    size += Buffer.byteLength(xml);
    if (size > 32000000) throw new Error('Statement document exceeds XML limit');
    parts.push(xml);
  }
  function table(widths: number[], headers: string[], rightFrom: number) {
    add('<w:tbl><w:tblPr><w:tblW w:w="' + widths.reduce((a, b) => a + b) + '" w:type="dxa"/>' +
      '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/></w:tblBorders>' +
      '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
      widths.map(width => '<w:gridCol w:w="' + width + '"/>').join('') + '</w:tblGrid>');
    function row(values: string[], bold = false, depth = 0, heading = false) {
      if (depth > 100) throw new Error('Invalid statement depth');
      add('<w:tr>' + (heading ? '<w:trPr><w:tblHeader/></w:trPr>' : ''));
      values.forEach((value, i) => add('<w:tc><w:tcPr><w:tcW w:w="' + widths[i] + '" w:type="dxa"/></w:tcPr>' +
        paragraph(value, 18, heading || (bold && i !== 1), 20, 20, { indent: i === 0 ? depth * 360 : 0, right: i >= rightFrom }) + '</w:tc>'));
      add('</w:tr>');
    }
    row(headers, true, 0, true);
    return row;
  }
  const current = longDate(header.currentPeriodEnd);
  const prior = header.priorPeriodEnd && longDate(header.priorPeriodEnd);
  add('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>');
  add(paragraph(header.entity, 26, true, 0, 40));
  add(paragraph(banner, 16, true, 0, 120));
  add(paragraph('Framework ' + header.framework + ' · amounts in ' + header.currency + ' · presented in whole units', 18));
  for (const statement of statements) {
    add(paragraph(statement.title, 22, true, 280, 100));
    const prefix = ['PROFIT_OR_LOSS', 'CASH_FLOWS', 'CHANGES_IN_EQUITY'].includes(statement.code) ? 'Year ended ' : 'As at ';
    const row = table([4900, 800, 1900, 1900], ['', 'Note', prefix + current, prior ? prefix + prior : 'Prior period not supplied'], 1);
    for (const r of statement.rows) {
      const heading = r.kind === 'HEADING';
      row([r.label, r.noteReference ?? '', heading ? '' : statementAmount(r.current), heading ? '' : statementAmount(r.prior)],
        r.kind !== 'LINE', r.depth);
    }
    add('</w:tbl>');
  }
  add(paragraph('Notes and disclosures', 22, true, 280, 100));
  if (!notes.length) add(paragraph('No package note disclosures or note schedules were supplied.', 18));
  for (const note of notes) {
    add(paragraph('Note ' + note.number + ' · ' + note.code, 20, true, 180));
    for (const [period, d] of [['Current period ending ' + current, note.current],
      [prior ? 'Comparative period ending ' + prior : 'Comparative period not supplied', note.comparative]] as const) {
      const na = d.state === 'PREPARER_MARKED_NOT_APPLICABLE_UNREVIEWED';
      const status = na ? 'preparer-marked not applicable, unreviewed' :
        d.state === 'NOT_SUPPLIED' ? 'not supplied' : 'preparer-supplied, unreviewed';
      add(paragraph(period + ' · ' + status, 16, true));
      const content = na ? d.rationale === null ? null : 'Preparer rationale: ' + d.rationale : d.text;
      if (content?.trim()) add(paragraph(content, 18));
    }
    if (!note.amounts.length) add(paragraph('No numeric note schedule was supplied for this note.', 16));
    else {
      const row = table([3700, 1600, 1000, 1600, 1600], ['Face line', 'Statement', 'Currency', 'Current amount', 'Comparative amount'], 3);
      for (const a of note.amounts) row([a.faceDestinationCode + ' · ' + a.label, a.statementSection, a.currency,
        statementAmount(a.current), statementAmount(a.comparative)]);
      add('</w:tbl>');
    }
    for (const a of note.amounts) {
      for (const [period, ref] of [['current', a.currentEvidenceReference], ['comparative', a.comparativeEvidenceReference]]) {
        if (ref?.trim()) add(paragraph('Preparer reference (' + a.faceDestinationCode + ' · ' + period + ' period; not independently verified): ' + ref, 14));
      }
    }
  }
  add(paragraph('Basis of this presentation', 18, true, 280));
  for (const line of officeBasis(basis)) add(paragraph(line, 14));
  add('<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>');
  const bytes = packageWordDocument(parts.join(''));
  if (bytes.length > 20000000) throw new Error('Statement document exceeds limit');
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'),
    provenance: { renderer: 'auditspherejs.statement-docx.v1', snapshotHash: identity.snapshotHash } };
}
