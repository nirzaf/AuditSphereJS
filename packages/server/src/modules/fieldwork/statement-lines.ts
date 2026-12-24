import { Inject, Injectable } from '@nestjs/common';
import { taxonomyStatementSections } from '@auditsphere/contracts';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { activeGrants, roleCapabilityAllowed } from '../../platform/authorization.js';
import { CLOCK, type Clock } from '../../platform/clock.js';
import { DATABASE, type Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
type Section = typeof taxonomyStatementSections[number];
type Line = { code: string; label: string; section: Section };
const HISTORY = 50;

/** A first list for a trading or service company under IFRS. The firm changes it before it approves it. */
const suggestion: Record<Section, [string, string][]> = {
  ASSETS: [['PPE', 'Property, plant and equipment'], ['RIGHT_OF_USE', 'Right-of-use assets'], ['INTANGIBLES', 'Intangible assets'], ['INVESTMENT_PROPERTY', 'Investment property'],
    ['INVESTMENTS', 'Investments'], ['INVENTORY', 'Inventories'], ['CONTRACT_ASSETS', 'Contract assets'], ['RECEIVABLES', 'Trade and other receivables'],
    ['DUE_FROM_RELATED', 'Due from related parties'], ['PREPAYMENTS', 'Prepayments and advances'], ['DEPOSITS', 'Term deposits'], ['CASH', 'Cash and cash equivalents']],
  LIABILITIES: [['LOANS', 'Borrowings'], ['LEASES', 'Lease liabilities'], ['END_OF_SERVICE', "Employees' end of service benefits"], ['PROVISIONS', 'Provisions'],
    ['CONTRACT_LIABILITIES', 'Contract liabilities'], ['PAYABLES', 'Trade and other payables'], ['DUE_TO_RELATED', 'Due to related parties'], ['TAX_PAYABLE', 'Income tax payable']],
  EQUITY: [['CAPITAL', 'Share capital'], ['LEGAL_RESERVE', 'Legal reserve'], ['OTHER_RESERVES', 'Other reserves'], ['RETAINED', 'Retained earnings'], ['PARTNER_ACCOUNTS', "Shareholders' current accounts"]],
  INCOME: [['REVENUE', 'Revenue'], ['OTHER_INCOME', 'Other income'], ['FINANCE_INCOME', 'Finance income']],
  EXPENSE: [['COST_OF_SALES', 'Cost of sales'], ['STAFF_COSTS', 'Staff costs'], ['EXPENSES', 'General and administrative expenses'], ['SELLING', 'Selling and distribution expenses'],
    ['DEPRECIATION', 'Depreciation and amortisation'], ['IMPAIRMENT', 'Impairment losses'], ['FINANCE_COSTS', 'Finance costs'], ['INCOME_TAX', 'Income tax expense']],
  OCI: [['OCI', 'Other comprehensive income']],
};
export const suggestedStatementLines: readonly Line[] = taxonomyStatementSections.flatMap(section => suggestion[section].map(([code, label]) => ({ code, label, section })));

const line = z.strictObject({ code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{0,59}$/), label: z.string().trim().min(2).max(200), section: z.enum(taxonomyStatementSections) });
const draft = z.strictObject({ expectedVersion: z.number().int().nonnegative(), lines: z.array(line).min(1).max(500), reviewed: z.literal(true) });
const approval = z.strictObject({ version: z.number().int().positive(), reviewed: z.literal(true) });
const invalid = (message: string) => new UiError(400, 'request.invalid', message);

/**
 * The lines of the financial statements that accounts are mapped to. One list serves the whole firm. An approved list never
 * changes: mappings and statements keep the version they were made with, and a change is a new version.
 */
@Injectable()
export class StatementLineService {
  constructor(@Inject(DATABASE) private readonly database: Database, @Inject(CLOCK) private readonly clock: Clock) {}

  /** Everybody on an audit team maps accounts, so all of them read the lists. */
  async read(actor: StaffSessionActor) {
    return this.database.$transaction(async tx => {
      const canPrepare = await this.may(tx, actor, 'TAXONOMY_MANAGE');
      if (!canPrepare && !await this.may(tx, actor, 'FIELDWORK_WRITE')) throw new UiError(403, 'scope.denied', 'The statement lines are for the audit teams.');
      const rows = await tx.taxonomyVersion.findMany({ where: { firmId: actor.firmId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }], take: HISTORY,
        include: { lines: { orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }], take: 2000 } } });
      const people = new Map((await tx.user.findMany({ where: { id: { in: rows.flatMap(row => [row.createdBy, ...(row.approvedBy ? [row.approvedBy] : [])]) } },
        select: { id: true, displayName: true, email: true } })).map(user => [user.id, user.displayName ?? user.email]));
      const latest = rows[0];
      return { version: latest?.version ?? 0, canPrepare, suggested: suggestedStatementLines,
        canApprove: latest?.status === 'DRAFT' && canPrepare && latest.createdBy !== actor.userId,
        lists: rows.map(row => ({ id: row.id, name: row.name, version: row.version, status: row.status, preparedBy: people.get(row.createdBy) ?? null, preparedAt: row.createdAt.toISOString(),
          approvedBy: row.approvedBy ? people.get(row.approvedBy) ?? null : null, approvedAt: row.approvedAt?.toISOString() ?? null,
          lines: row.lines.map(({ code, label, statementSection }) => ({ code, label, section: statementSection })) })) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async prepare(actor: StaffSessionActor, input: unknown) {
    const parsed = draft.safeParse(input);
    if (!parsed.success) throw invalid('Give every line a code (capital letters, digits and _), a name and a part of the statements.');
    const { lines, expectedVersion } = parsed.data, codes = new Set(lines.map(item => item.code));
    if (codes.size !== lines.length) throw invalid('Two lines have the same code.');
    return this.change(actor, async (tx, latest) => {
      if ((latest?.version ?? 0) !== expectedVersion) throw new UiError(400, 'revision.stale', 'Somebody else prepared a list meanwhile. Refresh the page.');
      if (latest?.status === 'DRAFT') throw new UiError(400, 'gate.blocked', 'A prepared list waits for its approval. Approve it first.');
      const version = expectedVersion + 1;
      const { id } = await tx.taxonomyVersion.create({ data: { firmId: actor.firmId, name: `Statement lines ${version}`, version, createdBy: actor.userId,
        lines: { create: lines.map(({ code, label, section }, sortOrder) => ({ code, label, statementSection: section, sortOrder })) } } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'STATEMENT_LINES_PREPARED', detail: { firmId: actor.firmId, id, version, lines: lines.length } });
      return { value: id };
    });
  }

  /** Somebody else reads the prepared list and approves it for the firm. */
  async approve(actor: StaffSessionActor, input: unknown) {
    const parsed = approval.safeParse(input);
    if (!parsed.success) throw invalid('Read the list and confirm it.');
    return this.change(actor, async (tx, latest) => {
      if (latest?.version !== parsed.data.version || latest.status !== 'DRAFT') throw new UiError(400, 'revision.stale', 'This list is not waiting for approval any more. Refresh the page.');
      if (latest.createdBy === actor.userId) throw new UiError(400, 'gate.blocked', 'Somebody else approves the list that you prepared.');
      await tx.taxonomyVersion.update({ where: { id: latest.id }, data: { status: 'APPROVED', approvedBy: actor.userId, approvedAt: this.clock.now() } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: 'STATEMENT_LINES_APPROVED', detail: { firmId: actor.firmId, id: latest.id, version: latest.version } });
      return { value: latest.id };
    });
  }

  private async change<T>(actor: StaffSessionActor, work: (tx: Tx, latest: { id: string; version: number; status: string; createdBy: string } | null) => Promise<T>) {
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
      if (!await this.may(tx, actor, 'TAXONOMY_MANAGE')) throw new UiError(403, 'scope.denied', 'Managers and Partners keep the statement lines.');
      return work(tx, await tx.taxonomyVersion.findFirst({ where: { firmId: actor.firmId }, orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, version: true, status: true, createdBy: true } }));
    });
  }

  /** The list belongs to the firm. A right on any engagement of the firm is enough, as for the mapping itself. */
  private async may(tx: Tx, actor: StaffSessionActor, capability: 'TAXONOMY_MANAGE' | 'FIELDWORK_WRITE') {
    const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { role: true, active: true } });
    return !!user?.active && roleCapabilityAllowed(user.role, capability) && (await activeGrants(tx, actor.userId, capability, this.clock.now())).some(grant => grant.firmId === actor.firmId);
  }
}
