import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { confirmationResults } from '../fieldwork/public.js';

type Tx = Prisma.TransactionClient;
type Cell = string | number | boolean | Date | null | undefined | { toFixed(): string };
const text = (value: Cell) => value === null || value === undefined ? '' : value instanceof Date ? value.toISOString() : typeof value === 'object' ? value.toFixed() : String(value);
/** A table that opens in every spreadsheet. A text that a spreadsheet would run as a formula is marked as text. */
function table(header: string[], rows: Cell[][]) {
  const cell = (value: Cell) => {
    const plain = text(value), safe = /^[=+@\t\r]|^-(?!\d+(\.\d+)?$)/.test(plain) ? `'${plain}` : plain;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return Buffer.from('\uFEFF' + [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n', 'utf8');
}

/**
 * The working papers of an audit as tables for the archive: what was done, by whom, with which evidence, and who reviewed it. Digital evidence
 * is listed with its checksum and place, and paper evidence with its reference (docs/parity D-P105). The order is fixed, so the same file gives
 * the same tables.
 */
export async function workingPapers(tx: Tx, scope: Scope) {
  const { firmId, clientId, engagementId } = scope, where = { firmId, clientId, engagementId };
  const adoption = await tx.auditWorkprogramAdoption.findFirst({ where, orderBy: { version: 'desc' }, select: { id: true } });
  const procedures = adoption ? await tx.auditWorkprogramProcedure.findMany({ where: { ...where, adoptionId: adoption.id }, orderBy: [{ ordinal: 'asc' }, { id: 'asc' }],
    select: { procedureCode: true, title: true, events: { orderBy: { revision: 'asc' } } } }) : [];
  const samples = await tx.auditSample.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { procedure: { select: { procedureCode: true } }, decisions: { orderBy: { decidedAt: 'asc' } },
    items: { orderBy: { ordinal: 'asc' }, include: { ledgerLine: { select: { stableLineId: true, journal: { select: { stableJournalId: true, postingDate: true } } } }, results: { orderBy: { revision: 'asc' } } } } } });
  const notes = await tx.reviewNote.findMany({ where, orderBy: [{ raisedAt: 'asc' }, { id: 'asc' }] });
  const journals = await tx.adjustmentJournal.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { lines: { orderBy: [{ draftRevision: 'asc' }, { position: 'asc' }] } } });
  const memoranda = await tx.summaryReviewMemorandum.findMany({ where, orderBy: { version: 'asc' }, include: { clearances: { orderBy: { clearedAt: 'asc' } } } });
  const versions = await tx.documentVersion.findMany({ where: { engagementId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { document: { select: { filename: true, category: true } } } });
  const balances = await tx.periodDatasetRow.findMany({ where: { dataset: where }, orderBy: [{ datasetId: 'asc' }, { sourceLine: 'asc' }, { id: 'asc' }] });
  const findings = await tx.nativeAuditFinding.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { actor: { select: { displayName: true } },
    amendments: { orderBy: { resultRevision: 'asc' }, select: { resultRevision: true, action: true, after: true, createdAt: true, actor: { select: { displayName: true } } } },
    papers: { orderBy: { linkedAt: 'asc' }, select: { revision: true, procedure: { select: { procedureCode: true } } } } } });
  const events = await tx.auditEvent.findMany({ where: { engagementId, NOT: { action: { startsWith: 'RECORDS_ARCHIVE' } } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { createdAt: true, actorId: true, actorKind: true, action: true, resourceType: true, resourceId: true, payload: true } });
  const ids = [...new Set([...procedures.flatMap(row => row.events.map(item => item.actorUserId)), ...samples.flatMap(row => [...row.decisions.map(item => item.decidedBy), ...row.items.flatMap(item => item.results.map(result => result.testedBy))]),
    ...notes.flatMap(row => [row.raisedBy, row.resolvedBy]), ...journals.map(row => row.createdBy), ...memoranda.flatMap(row => [row.compiledByUserId, ...row.clearances.map(item => item.partnerUserId)]),
    ...versions.map(row => row.createdBy), ...events.map(row => row.actorId)])].filter(id => id !== null);
  const people = new Map((await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, email: true } })).map(user => [user.id, user.displayName ?? user.email]));
  const person = (id: string | null) => id ? people.get(id) ?? id : '';
  const references = (value: Prisma.JsonValue) => Array.isArray(value) ? value.join('; ') : '';
  const paper = (name: string, header: string[], rows: Cell[][]) => ({ entryKind: 'WORKING_PAPER', relativeName: `working-papers/${name}.csv`, payloadBytes: table(header, rows) });
  return [
    paper('procedures', ['Procedure', 'Title', 'Revision', 'Step', 'Status', 'Work performed', 'Evidence and physical references', 'Conclusion', 'Reason or review comment', 'Person', 'Time'],
      procedures.flatMap(row => row.events.length ? row.events.map(item => [row.procedureCode, row.title, item.revision, item.eventKind, item.status, item.workPerformed, references(item.evidenceReferences), item.conclusion,
        item.rationale, person(item.actorUserId), item.occurredAt]) : [[row.procedureCode, row.title, 0, '', 'OPEN', '', '', '', '', '', '']])),
    paper('samples', ['Procedure', 'Account', 'Side', 'Method', 'Entry', 'Journal', 'Line', 'Posting date', 'Amount', 'Why selected', 'Result revision', 'Exception', 'Audited amount', 'Work performed', 'Evidence', 'Tested by', 'Tested at'],
      samples.flatMap(sample => sample.items.flatMap(item => (item.results.length ? item.results : [null]).map(result => [sample.procedure.procedureCode, sample.accountCode, sample.side, sample.method, item.ordinal,
        item.ledgerLine.journal.stableJournalId, item.ledgerLine.stableLineId, item.ledgerLine.journal.postingDate.toISOString().slice(0, 10), item.amount, item.reason, result?.revision, result?.deviation, result?.auditedAmount,
        result?.workPerformed, result?.evidenceReference, person(result?.testedBy ?? null), result?.testedAt])))),
    paper('sample-reviews', ['Procedure', 'Account', 'Decision', 'Comment', 'Person', 'Time'],
      samples.flatMap(sample => sample.decisions.map(row => [sample.procedure.procedureCode, sample.accountCode, row.decision, row.comment, person(row.decidedBy), row.decidedAt]))),
    paper('review-notes', ['Paper', 'Note', 'Status', 'Raised by', 'Raised at', 'Answer', 'Closed by', 'Closed at'],
      notes.map(row => [row.workpackage, row.body, row.status, person(row.raisedBy), row.raisedAt, row.resolution, person(row.resolvedBy), row.resolvedAt])),
    paper('confirmations', ['Date', 'Area', 'Respondent', 'Amount in the books', 'Currency', 'State'],
      (await confirmationResults(tx, scope)).map(row => [row.date, row.area, row.respondent, row.amount, row.currency, row.open ? 'Open' : 'Resolved'])),
    paper('trial-balances', ['Dataset', 'Row', 'Entity', 'Account', 'Name', 'Closing balance', 'Currency'], balances.map(row => [row.datasetId, row.sourceLine, row.entity, row.accountCode, row.accountName, row.amount, row.currency])),
    paper('adjustments', ['Reference', 'Description', 'Status', 'Revision', 'Line', 'Account', 'Debit', 'Credit', 'Prepared by', 'Prepared at'],
      journals.flatMap(row => row.lines.map(line => [row.reference, row.memo, row.status, line.draftRevision, line.position, line.accountCode, line.debit, line.credit, person(row.createdBy), row.createdAt]))),
    paper('review-memorandum', ['Version', 'Recommendations', 'Compiled by', 'Compiled at', 'Cleared by', 'Cleared at'],
      memoranda.flatMap(row => (row.clearances.length ? row.clearances : [null]).map(clearance => [row.version, row.recommendations, person(row.compiledByUserId), row.compiledAt, person(clearance?.partnerUserId ?? null), clearance?.clearedAt]))),
    paper('findings', ['Finding', 'Revision', 'Step', 'Type', 'Impact', 'Amount', 'Status', 'Response of management', 'Recommendation', 'Working papers and versions', 'Person', 'Time'],
      findings.flatMap(row => {
        const text = (value: Prisma.JsonValue, key: string) => { const found = value && typeof value === 'object' && !Array.isArray(value) ? value[key] : null; return typeof found === 'string' ? found : ''; };
        const papers = row.papers.map(item => `${item.procedure.procedureCode} version ${item.revision}`).join('; ');
        return [[row.id, '1', 'RAISED', row.findingType, row.impactDescription, row.monetaryAmount, 'OPEN', '', '', papers, row.actor.displayName, row.createdAt],
          ...row.amendments.map(item => [row.id, String(item.resultRevision), item.action, row.findingType, row.impactDescription, row.monetaryAmount, text(item.after, 'status'), text(item.after, 'managementResponse'),
            text(item.after, 'letterRecommendation'), papers, item.actor.displayName, item.createdAt])];
      })),
    paper('evidence-documents', ['File', 'Folder', 'Version', 'SHA-256', 'Bytes', 'Stored with', 'Reference', 'Added by', 'Added at'],
      versions.map(row => [row.document.filename, row.document.category, row.sequence, row.sha256, row.sizeBytes, row.provider, row.storageReference, person(row.createdBy), row.createdAt])),
    paper('audit-trail', ['Time', 'Person', 'Action', 'Record', 'Record ID', 'Details'],
      events.map(row => [row.createdAt, row.actorKind === 'USER' ? person(row.actorId) : row.actorKind, row.action, row.resourceType, row.resourceId, JSON.stringify(row.payload)])),
  ];
}
