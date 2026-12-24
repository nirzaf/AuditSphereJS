import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { sampleSummaries } from './audit-samples.js';
import { confirmationResults } from './release-correspondence.js';

type Tx = Prisma.TransactionClient;
/** One fact and the page of the engagement that holds its evidence. */
type Line = { label: string; detail: string };
export type MemorandumSection = { key: string; title: string; path: string; lines: Line[]; total: string | null };
const MOST = 200;
const sentence = (code: string) => { const words = code.toLowerCase().replaceAll('_', ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
const plain = (value: Decimal6) => value.toTrimmed();

/**
 * What the review memorandum summarises: materiality, high risks and estimates, proposed adjustments, uncorrected differences, samples, going
 * concern, confirmations and review notes. It is read from the audit file; nobody types it.
 */
export async function memorandumSummary(tx: Tx, scope: Scope, assessmentId: string) {
  const { firmId, clientId, engagementId } = scope, where = { firmId, clientId, engagementId };
  const materiality = await tx.materialityAssessment.findUniqueOrThrow({ where: { id: assessmentId }, select: { planningMateriality: true, tolerableError: true, sadThreshold: true, currency: true } });
  const { currency } = materiality, amount = (value: { toFixed(): string }) => `${plain(Decimal6.from(value.toFixed()))} ${currency}`;
  const risks = await tx.riskItem.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 2000,
    select: { title: true, assessments: { orderBy: [{ assessedAt: 'desc' }, { id: 'desc' }], take: 1, select: { band: true, fraudRisk: true, criticalEstimate: true, clearances: { select: { note: true } } } } } });
  const journals = await tx.adjustmentJournal.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 2000,
    select: { id: true, reference: true, memo: true, status: true, lines: { orderBy: { draftRevision: 'desc' }, select: { draftRevision: true, debit: true } } } });
  const decisions = new Map((await tx.nativeJournalManagementDecision.findMany({ where, orderBy: { journalRevision: 'asc' }, select: { journalId: true, decision: true } })).map(row => [row.journalId, row.decision]));
  const differences = await tx.nativeAuditDifferenceEvent.findMany({ where: { ...where, action: 'DECLARE' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 500, select: { fields: true } });
  const concern = await tx.nativeGoingConcernRevision.findFirst({ where, orderBy: [{ revision: 'desc' }, { id: 'desc' }], select: { action: true, resultJson: true } });
  const samples = (await sampleSummaries(tx, scope)).filter(row => row.status !== 'WITHDRAWN');
  const confirmations = await confirmationResults(tx, scope), notes = await tx.reviewNote.groupBy({ by: ['status'], where, _count: true, orderBy: { status: 'asc' } });

  const debit = (journal: (typeof journals)[number]) => Decimal6.sum(journal.lines.filter(line => line.draftRevision === journal.lines[0]?.draftRevision).map(line => Decimal6.from(line.debit.toFixed())));
  const amounts = differences.map(row => row.fields as { amount: string; accountArea: string; differenceType: string });
  const signed = amounts.map(row => Decimal6.from(row.amount)), gross = Decimal6.sum(signed.map(value => value.abs())), net = Decimal6.sum(signed);
  const rated = risks.flatMap(risk => { const [assessment] = risk.assessments; return assessment ? [{ title: risk.title, ...assessment }] : []; });
  const section = (key: string, title: string, path: string, lines: Line[], total: string | null = null): MemorandumSection =>
    ({ key, title, path, total: lines.length > MOST ? `${total ? `${total}. ` : ''}The first ${MOST} of ${lines.length} are listed.` : total, lines: lines.slice(0, MOST) });
  const sections = [
    section('MATERIALITY', 'Materiality', 'audit-plan', [{ label: 'Overall', detail: amount(materiality.planningMateriality) }, { label: 'Tolerable error', detail: amount(materiality.tolerableError) },
      { label: 'Clearly trivial', detail: amount(materiality.sadThreshold) }]),
    section('RISKS', 'High and fraud risks', 'audit-plan', rated.filter(row => row.band === 'RED' || row.fraudRisk).map(row => ({ label: row.title,
      detail: [sentence(row.band), row.fraudRisk ? 'fraud risk' : '', row.clearances[0] ? `cleared by the Partner: ${row.clearances[0].note}` : 'not cleared by the Partner'].filter(Boolean).join(', ') }))),
    section('ESTIMATES', 'Significant estimates', 'audit-plan', rated.filter(row => row.criticalEstimate).map(row => ({ label: row.title, detail: sentence(row.band) }))),
    section('ADJUSTMENTS', 'Proposed adjustments', 'audit-fieldwork', journals.map(row => ({ label: `${row.reference} ${row.memo}`, detail: `${plain(debit(row))} ${currency}, ${sentence(row.status).toLowerCase()}${
      decisions.has(row.id) ? `, management: ${sentence(decisions.get(row.id)!).toLowerCase()}` : ''}` })), journals.length ? `${plain(Decimal6.sum(journals.map(debit)))} ${currency} in ${journals.length} adjustments` : null),
    section('DIFFERENCES', 'Uncorrected differences', 'audit-fieldwork/uncorrected-differences', amounts.map((row, index) => ({ label: `${sentence(row.accountArea)}, ${sentence(row.differenceType).toLowerCase()}`, detail: `${plain(signed[index]!)} ${currency}` })),
      amounts.length ? `Gross ${plain(gross)} ${currency}, net ${plain(net)} ${currency}, overall materiality ${amount(materiality.planningMateriality)}` : null),
    section('SAMPLES', 'Exceptions in samples', 'audit-fieldwork/samples', samples.filter(row => row.deviations).map(row => ({ label: `${row.procedureCode}, account ${row.accountCode}`,
      detail: `${row.deviations} exceptions, known ${row.known} ${currency}${row.projected === null ? '' : `, projected ${row.projected} ${currency}`}, tolerable ${row.tolerable} ${currency}` }))),
    section('GOING_CONCERN', 'Going concern', 'completion/going-concern', concern ? [{ label: sentence(String((concern.resultJson as { conclusion?: string }).conclusion ?? 'NOT_ASSESSED')), detail: concern.action === 'REVIEW' ? 'Reviewed' : 'Not reviewed' }] : []),
    section('CONFIRMATIONS', 'Confirmations without a usable reply', 'confirmations', confirmations.filter(row => row.open).map(row => ({ label: row.respondent, detail: `${row.area}, ${row.amount} ${row.currency}` })),
      confirmations.length ? `${confirmations.filter(row => !row.open).length} of ${confirmations.length} are resolved` : null),
    section('NOTES', 'Review notes', 'audit-fieldwork', notes.map(row => ({ label: sentence(row.status), detail: String(row._count) }))),
  ];
  // Replies and answers to notes keep arriving while the Partner reads. The Partner sees their state when signing.
  const pinned = sections.filter(row => !['CONFIRMATIONS', 'NOTES'].includes(row.key));
  return { summary: { version: 1, sections }, sourceDigest: createHash('sha256').update(JSON.stringify(pinned)).digest('hex') };
}
