// What management answers for before the auditors sign (docs/parity D-P90, ISA 700.49 and ISA 580.14): the statements it approved
// and the representation letter it signed.
import type { Prisma } from '../../generated/prisma/client.js';
import type { Scope } from '../../platform/authorization.js';
import { validateRepresentationAlignment, type RepresentationAlignmentResult } from './representation-alignment.js';

type EvidenceCode = 'STATEMENTS_MISSING' | 'STATEMENTS_NOT_MANAGEMENT_APPROVED' | Extract<RepresentationAlignmentResult, { ok: false }>['code'];
export type EvidenceBlocker = { code: EvidenceCode; message: string };

/** The newest statements, in the version management saw last, are approved by management and nobody asked for a change since. */
export async function statementsApprovalBlocker(tx: Prisma.TransactionClient, scope: Scope): Promise<EvidenceBlocker | null> {
  const statements = await tx.financialPackage.findFirst({ where: { build: scope }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { packageDecisions: { orderBy: { sequence: 'desc' }, take: 500, select: { stage: true, decision: true, compositionId: true, textRenderId: true } } } });
  if (!statements) return { code: 'STATEMENTS_MISSING', message: 'Build the financial statements first. The report gives an opinion on them.' };
  const [newest] = statements.packageDecisions;
  const version = statements.packageDecisions.filter(row => row.compositionId === newest?.compositionId && row.textRenderId === newest.textRenderId);
  const approval = version.findIndex(row => row.stage === 'MANAGEMENT_APPROVAL');
  if (approval < 0 || version[approval]!.decision !== 'APPROVED')
    return { code: 'STATEMENTS_NOT_MANAGEMENT_APPROVED', message: 'The management of the client has not approved the current financial statements yet.' };
  if (version.slice(0, approval).some(row => row.decision !== 'APPROVED'))
    return { code: 'STATEMENTS_NOT_MANAGEMENT_APPROVED', message: 'A change to the financial statements was asked for after management approved them.' };
  return null;
}

/** Everything management owes before a report with this date is signed or authorized. */
export async function reportEvidenceBlockers(tx: Prisma.TransactionClient, scope: Scope, reportDate?: Date | null): Promise<EvidenceBlocker[]> {
  const letter = await validateRepresentationAlignment(tx, scope, { reportDate });
  return [await statementsApprovalBlocker(tx, scope), letter.ok ? null : letter.code === 'SIGNED_LOR_MISSING'
    ? { code: letter.code, message: 'The signed representation letter is missing, or the Partner has not checked it yet.' }
    : { code: letter.code, message: `${letter.message}.` }].filter(blocker => blocker !== null);
}
