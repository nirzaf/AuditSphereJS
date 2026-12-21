import { SaxesParser } from 'saxes';
import { unzip } from '../../platform/docx.js';

const headings = {
  scope: 'Scope of work', deliverables: 'Deliverables', timeline: 'Timeline',
  exclusions: 'Exclusions', dependencies: 'Client responsibilities and dependencies',
};
export type AmendmentField = keyof typeof headings;
export const AMENDMENT_FIELDS = Object.keys(headings) as AmendmentField[];
type Terms = Record<AmendmentField, string | null>;

export function amendmentBasis(document: { supersedesDocumentId: string | null; bytes: Uint8Array }, proposal: Terms): Terms | null {
  if (document.supersedesDocumentId) return readAmendedTerms(document.bytes);
  const { scope, deliverables, timeline, exclusions, dependencies } = proposal;
  return { scope, deliverables, timeline, exclusions, dependencies };
}

// Only read the firm's digest-verified generated letter. The signed upload is a separate artifact.
// Each section in renderDeliverableDocx has a bold heading and each term is one plain paragraph.
export function readAmendedTerms(bytes: Uint8Array): Terms | null {
  const xml = unzip(bytes)?.get('word/document.xml');
  if (!xml) return null;
  const paragraphs: { heading: boolean; value: string }[] = [];
  const parser = new SaxesParser();
  let heading = false, inText = false, value = '';
  try {
    parser.on('doctype', () => { throw new Error('Unexpected document type'); });
    parser.on('opentag', tag => {
      if (tag.name === 'w:p') { heading = false; value = ''; }
      if (tag.name === 'w:b') heading = true;
      if (tag.name === 'w:t') inText = true;
    });
    parser.on('text', text => { if (inText) value += text; });
    parser.on('closetag', tag => {
      if (tag.name === 'w:t') inText = false;
      if (tag.name === 'w:p') paragraphs.push({ heading, value });
    });
    parser.write(new TextDecoder('utf-8', { fatal: true }).decode(xml)).close();
  } catch { return null; }

  const titles = paragraphs.map(p => p.heading ? p.value : null);
  let cursor = titles.indexOf(headings.scope);
  if (cursor < 0 || titles.indexOf('Amendment to agreed terms') < 0) return null;
  const result: Terms = { scope: null, deliverables: null, timeline: null, exclusions: null, dependencies: null };
  for (const key of AMENDMENT_FIELDS) {
    const title = headings[key];
    if (titles[cursor] !== title) {
      if (key === 'scope' || key === 'deliverables' || titles.includes(title)) return null;
      continue;
    }
    const body = paragraphs[cursor + 1];
    if (titles.lastIndexOf(title) !== cursor || !body || body.heading || !body.value.trim()) return null;
    result[key] = body.value;
    cursor += 2;
  }
  return titles[cursor] === 'Firm contact' ? result : null;
}
