import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';

export type Allocation = {
  sourceAccountCode: string; destinationCode: string; statementSection: string; fraction: string;
  rationale: string; auditArea: string | null; residualPolicy: string;
};
export type MappingAccount = { accountCode: string; accountName: string; amount: string; currency: string };
export type Destination = { code: string; name: string; statementSection: string };
export type MappingBase = {
  firmId: string; userId: string; baseMappingId: string; revision: string; blocker: string | null;
  accounts: readonly MappingAccount[]; allocations: readonly Allocation[]; destinations: readonly Destination[];
};

const invalid = (message: string) => new UiError(400, 'mapping.invalid', message);
const limit = (message: string) => new UiError(400, 'gate.blocked', message);
const token = z.string().min(1).max(100).refine(v => !!v.trim() && !v.includes('\0'));
const split = z.object({
  destinationCode: token, fraction: z.string().max(8).regex(/^[01](\.\d{1,6})?$/),
  rationale: z.string().max(2000).refine(v => !!v.trim() && !v.includes('\0')),
  auditArea: z.string().max(100).refine(v => !v.includes('\0')).nullish(),
});
const intent = z.object({
  requestId: z.uuid().transform(v => v.toLowerCase()).refine(v => v !== '00000000-0000-0000-0000-000000000000'),
  baseRevision: z.string().regex(/^[a-f0-9]{64}$/),
  changes: z.array(z.object({ accountCode: token, splits: z.array(split).min(1).max(20) })).min(1).max(200),
});

export const mappingDigest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const ordinal = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1;
const one = Decimal6.fromInput('1');

export function readIntent(input: unknown) {
  const parsed = intent.safeParse(input);
  if (!parsed.success) throw invalid('Provide a reviewed base and one to 200 account changes with one to 20 explicit splits each.');
  return parsed.data;
}

// Sort copies. An equivalent retry may arrive with rows in a different order. Keep original
// fraction spelling, rationale and audit-area text in the request identity.
export function mappingPurpose(base: Pick<MappingBase, 'firmId' | 'userId' | 'baseMappingId'>, draft: ReturnType<typeof readIntent>) {
  const { firmId, userId, baseMappingId } = base;
  const changes = [...draft.changes].sort((a, b) => ordinal(a.accountCode, b.accountCode)).map(change => ({
    accountCode: change.accountCode,
    splits: [...change.splits].sort((a, b) => ordinal(a.destinationCode, b.destinationCode))
      .map(s => ({ ...s, auditArea: s.auditArea ?? null })),
  }));
  return mappingDigest({ firmId, userId, baseMappingId, requestId: draft.requestId, baseRevision: draft.baseRevision, changes });
}

function indexBase(base: MappingBase) {
  if (base.accounts.length > 20000 || base.allocations.length > 5000 || base.destinations.length > 5000)
    throw limit('The mapping exceeds the interactive account, allocation or destination window.');
  const accounts = new Map(base.accounts.map(a => [a.accountCode, a]));
  const destinations = new Map(base.destinations.map(d => [d.code, d]));
  if (accounts.size !== base.accounts.length || destinations.size !== base.destinations.length)
    throw invalid('Source accounts and posting destinations must each have unique codes.');
  const before = new Map<string, Allocation[]>();
  for (const row of base.allocations) {
    const lines = before.get(row.sourceAccountCode) ?? [];
    lines.push(row);
    before.set(row.sourceAccountCode, lines);
  }
  return { accounts, destinations, before };
}

export function editorPage(base: MappingBase, page: number, search: string) {
  if (!Number.isInteger(page) || page < 1 || page > 1000 || search.length > 80)
    throw invalid('Choose a bounded account page and search.');
  const { before } = indexBase(base);
  const term = search.trim().toUpperCase();
  const matches = base.accounts.filter(a => a.accountCode.toUpperCase().includes(term) || a.accountName.toUpperCase().includes(term))
    .sort((a, b) => ordinal(a.accountCode, b.accountCode));
  if (page > Math.max(1, Math.ceil(matches.length / 25))) throw invalid('This account page is outside the filtered source.');
  return { sourceAccountCount: base.accounts.length, filteredCount: matches.length, page, pageSize: 25,
    accounts: matches.slice((page - 1) * 25, page * 25).map(row => ({ ...row, allocations: before.get(row.accountCode) ?? [] })),
    destinations: base.destinations, revision: base.revision, canCreate: !base.blocker, blocker: base.blocker };
}

export function allocationError(base: MappingBase, rows: readonly Allocation[]) {
  if (rows.length > 5000) throw limit('The proposed complete mapping exceeds the interactive allocation limit.');
  const { accounts, destinations } = indexBase(base);
  const sums = new Map<string, Decimal6>();
  const pairs = new Set<string>();
  for (const row of rows) {
    const code = row.sourceAccountCode;
    if (!accounts.has(code)) return 'A mapping allocation references an account outside the selected dataset.';
    const fraction = Decimal6.fromInput(row.fraction);
    if (!fraction.isPositive() || fraction.compare(one) > 0 || !row.rationale.trim())
      return 'Each allocation needs a positive fraction, destination, statement section and rationale.';
    if (row.residualPolicy !== 'LAST_DESTINATION') return 'Only the deterministic LAST_DESTINATION residual policy is supported.';
    const key = JSON.stringify([code, row.destinationCode]);
    if (pairs.has(key)) return 'A source account and destination may occur only once in a mapping version.';
    pairs.add(key);
    const node = destinations.get(row.destinationCode);
    if (!node || node.statementSection !== row.statementSection) return 'Choose an exact posting destination in the approved taxonomy.';
    sums.set(code, (sums.get(code) ?? Decimal6.zero()).add(fraction));
  }
  for (const [code, source] of accounts) {
    if (!Decimal6.fromInput(source.amount).isZero() && !sums.get(code)?.equals(one))
      return `Non-zero account ${code} must be allocated exactly 100%.`;
  }
  return null;
}

export function planMapping(base: MappingBase, input: unknown) {
  const draft = readIntent(input);
  if (draft.baseRevision !== base.revision) throw new UiError(409, 'revision.stale', 'Review the current mapping base.');
  const { accounts, destinations, before } = indexBase(base);
  const changed = new Set<string>();
  const changes = draft.changes.map(({ accountCode, splits }) => {
    if (changed.has(accountCode) || !accounts.has(accountCode)) throw invalid('Changes require distinct exact source accounts.');
    changed.add(accountCode);
    const after = splits.map(s => {
      const node = destinations.get(s.destinationCode);
      if (!node) throw invalid('Choose an exact posting destination in the approved taxonomy.');
      const fraction = Decimal6.fromInput(s.fraction);
      if (!fraction.isPositive() || fraction.compare(one) > 0) throw invalid('Enter exact fractions greater than zero up to one.');
      return { sourceAccountCode: accountCode, destinationCode: node.code, statementSection: node.statementSection,
        fraction: fraction.toFixed(), rationale: s.rationale.trim(), auditArea: s.auditArea?.trim() || null,
        residualPolicy: 'LAST_DESTINATION' };
    });
    return { accountCode, before: before.get(accountCode) ?? [], after };
  }).sort((a, b) => ordinal(a.accountCode, b.accountCode));
  const allocations = [...base.allocations.filter(a => !changed.has(a.sourceAccountCode)), ...changes.flatMap(c => c.after)]
    .sort((a, b) => ordinal(a.sourceAccountCode, b.sourceAccountCode) || ordinal(a.destinationCode, b.destinationCode));
  const error = allocationError(base, allocations);
  const requestHash = mappingPurpose(base, draft);
  const { requestId, baseRevision } = draft;
  const revision = mappingDigest({ baseRevision, requestId, requestHash, allocations });
  const blocker = base.blocker ?? error;
  return { allocations, preview: { baseMappingId: base.baseMappingId, requestId, baseRevision, revision, requestHash,
    changedAccountCount: changes.length, allocationCount: allocations.length, changes, canCreate: !blocker, blocker } };
}

// The last posting in ordinal destination order absorbs the rounding difference even for credits.
// Validate against the amounts being distributed, including accounts made non-zero by adjustments.
export function packageLines(base: MappingBase) {
  const error = allocationError(base, base.allocations);
  if (error) throw invalid(error);
  const { before } = indexBase(base);
  return [...base.accounts].sort((a, b) => ordinal(a.accountCode, b.accountCode)).flatMap(account => {
    const balance = Decimal6.fromInput(account.amount);
    const rows = (before.get(account.accountCode) ?? []).sort((a, b) => ordinal(a.destinationCode, b.destinationCode));
    let allocated = Decimal6.zero();
    return rows.map(({ sourceAccountCode, destinationCode, statementSection, fraction }, index) => {
      const rounded = balance.multiply(Decimal6.fromInput(fraction));
      const amount = index === rows.length - 1 ? balance.subtract(allocated) : rounded;
      allocated = allocated.add(amount);
      return { sourceAccountCode, destinationCode, statementSection, amount: amount.toFixed(),
        fraction: Decimal6.fromInput(fraction).toFixed(), currency: account.currency, roundingResidual: amount.subtract(rounded).toFixed() };
    });
  });
}

const submission = z.object({ intent, revision: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true) });

// Call with a freshly loaded, authorized base inside the write transaction. Persist only the
// allocations reconstructed here, never a client-provided preview or allocation list.
export function reviewedMapping(base: MappingBase, input: unknown) {
  const parsed = submission.safeParse(input);
  if (!parsed.success) throw invalid('Provide the reviewed mapping intent and revision.');
  const plan = planMapping(base, parsed.data.intent);
  if (plan.preview.revision !== parsed.data.revision)
    throw new UiError(409, 'revision.stale', 'The proposed mapping or reviewed context changed.');
  if (!plan.preview.canCreate) throw limit(plan.preview.blocker!);
  return plan;
}
