import { z } from 'zod';
import type { AdvancedSchedule, Prisma } from '../../generated/prisma/client.js';
import type { StaffSessionActor as Actor } from '../../platform/staff-session.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { UiError } from '../../platform/ui-errors.js';
import { scoped, parse, type Context } from './consolidation-workspace.js';
import { advancedMethods, calculateAdvanced, engineVersion, methodEvidence, sha256 } from './advanced-calculation.js';
import { verify } from './pack-integrity.js';
import { groupAccess } from './consolidation-groups.js';
import { latestReport } from './consolidation-runs.js';

type Tx = Prisma.TransactionClient;
const denied = () => new UiError(403, 'scope.denied');
const stale = () => new UiError(409, 'generation.stale', 'Refresh the advanced perimeter and evidence.');
const mismatch = () => new UiError(400, 'manifest.mismatch', 'Bind all approved sources and exact method evidence.');
const invalid = () => new UiError(400, 'mapping.invalid', 'Invalid schedule or independent review required.');
const newest = [{ createdAt: 'desc' }, { id: 'desc' }] as const;
const id = z.uuid().toLowerCase();
const digest = z.string().toLowerCase().regex(/^[a-f0-9]{64}$/);
const input = z.strictObject({ sourceManifestJson: z.string(), inputSnapshotJson: z.string() });
const evidence = z.object({
  sources: z.array(z.object({ componentId: id, kind: z.string().toUpperCase(), id, hash: digest })).min(1),
  reviewedJournals: z.array(z.object({ id })).optional(),
  nestedScopes: z.array(z.object({ scopeVersionId: id, runId: id, runHash: digest })).optional(),
});
const journalLine = z.object({ taxonomyCode: z.string(), debit: z.string().regex(/^\d+\.\d{6}$/), credit: z.string().regex(/^\d+\.\d{6}$/) });
function canonical(raw: string) {
  try {
    const obj: unknown = JSON.parse(raw, (_k: string, v: unknown, ctx?: { source?: string }) => {
      if (typeof v !== 'number') return v;
      if (!ctx?.source) throw invalid();
      return (JSON as JSON & { rawJSON(value: string): unknown }).rawJSON(ctx.source);
    });
    const json = JSON.stringify(obj);
    if (!json.startsWith('{') || json.length > 20000) throw invalid();
    return json;
  } catch { throw invalid(); }
}
function check(ctx: Context, write = false) {
  if (!advancedMethods.some(m => ctx.scope.method === m)) throw denied();
  if (write && ctx.basis.currentGroupRevision !== ctx.scope.groupRevision) throw stale();
}
function journalType(method: string) {
  return ['ACQUISITION_NCI_V1', 'ASSET_TRANSFER_ELIMINATION_V1', 'OWNERSHIP_CHANGE_V1'].includes(method)
    ? method.slice(0, -3) : null;
}
const approved = { some: { action: 'APPROVE' } };
const author = { id: true, createdAt: true, createdByUserId: true, approval: { select: { actorId: true, approvedAt: true } } } as const;
function state<T extends { approval: { actorId: string; approvedAt: Date } | null }>(row: T, initial: string) {
  const { approval, ...data } = row;
  return { ...data, status: approval ? 'APPROVED' : initial, approvedByUserId: approval?.actorId ?? null, approvedAt: approval?.approvedAt ?? null };
}

export const advancedWorkspace = (a: Actor, scopeId: string) => scoped(a, scopeId, false, async (tx, ctx) => {
  check(ctx);
  const { scope: s, access } = ctx;
  const schedules = await tx.advancedSchedule.findMany({ where: { scopeId }, take: 501, orderBy: [...newest], select: { ...author, inputDigest: true } });
  const executions = await tx.advancedExecution.findMany({ where: { scopeId }, take: 501, orderBy: [...newest], select: { ...author, outputDigest: true } });
  if (schedules.length > 500 || executions.length > 500) throw new UiError(400, 'scope.limit');
  const sources = await tx.componentPin.findMany({ where: { scopeId, approval: { isNot: null } }, orderBy: { id: 'asc' },
    select: { id: true, packId: true, packageHash: true } });
  const type = journalType(s.method);
  const reviewedJournals = type ? await tx.groupJournal.findMany({ where: { scopeId, journalType: type, reviews: approved },
    orderBy: { id: 'asc' }, select: { id: true } }) : undefined;
  return { scope: { id: scopeId, groupName: s.group.name, version: s.version, groupRevision: s.groupRevision,
    method: s.method, reportingCurrency: s.reportingCurrency, status: s.approval ? 'APPROVED' : 'DRAFT',
    approvedComponentCount: sources.length, approvedReviewedJournalCount: reviewedJournals?.length ?? 0 },
    schedules: schedules.map(r => state(r, 'SUBMITTED')), executions: executions.map(r => ({ ...state(r, 'VERIFIED'),
      comparativeSignedTotal: '0.000000', currentSignedTotal: '0.000000' })),
    canPrepare: access.prepare, canReview: access.manage, accessMode: 'OPERATIONAL', accessReason: null,
    suggestedSourceManifestJson: access.prepare ? JSON.stringify({ sources: sources.map(p => ({
      componentId: p.id, kind: 'EXTERNAL_PACK', id: p.packId, hash: p.packageHash })), reviewedJournals }, null, 2) : '' };
});

async function audit(tx: Tx, a: Actor, scopeId: string, action: string, id: string) {
  await tx.securityEvent.create({ data: { actorId: a.userId, action: 'consolidation.' + action, detail: { firmId: a.firmId, scopeId, id } } });
}

export const submitSchedule = (a: Actor, scopeId: string, body: unknown) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  check(ctx, true);
  const request = parse(input, body);
  const sourceManifest = canonical(request.sourceManifestJson), inputSnapshot = canonical(request.inputSnapshotJson);
  if (!z.object({ sources: z.array(z.unknown()).min(1) }).safeParse(JSON.parse(sourceManifest)).success) throw invalid();
  const key = { scopeId, sourceDigest: sha256(sourceManifest), inputDigest: sha256(inputSnapshot) };
  const prior = await tx.advancedSchedule.findUnique({ where: { scopeId_sourceDigest_inputDigest: key } });
  if (prior) return { value: prior.id };
  const row = await tx.advancedSchedule.create({ data: { ...key, sourceManifest, inputSnapshot, createdByUserId: a.userId } });
  await audit(tx, a, scopeId, 'schedule.submitted', row.id);
  return { value: row.id };
});

async function bind(tx: Tx, ctx: Context, a: Actor, schedule: AdvancedSchedule) {
  check(ctx, true);
  const { id: scopeId, method, groupId, groupRevision, reportingCurrency } = ctx.scope;
  if (!ctx.scope.approval || schedule.scopeId !== scopeId || sha256(schedule.inputSnapshot) !== schedule.inputDigest ||
      sha256(schedule.sourceManifest) !== schedule.sourceDigest) throw stale();
  const parsed = evidence.safeParse(JSON.parse(schedule.sourceManifest));
  if (!parsed.success) throw mismatch();
  const refs = parsed.data;
  const pins = await tx.componentPin.findMany({ where: { scopeId }, orderBy: { id: 'asc' },
    include: { approval: true, pack: { include: { decisions: true } } } });
  const byId = new Map(refs.sources.map(r => [r.componentId, r]));
  if (!pins.length || pins.length !== refs.sources.length || pins.length !== byId.size) throw mismatch();
  for (const pin of pins) {
    const p = pin.pack, ref = byId.get(pin.id);
    if (!p || !pin.approval || p.scopeId !== scopeId || p.groupId !== groupId || p.clientId !== pin.clientId || p.firmId !== a.firmId ||
        !p.decisions.some(d => d.action === 'APPROVE') || p.packDigest !== pin.packageHash ||
        ref?.kind !== 'EXTERNAL_PACK' || ref.id !== p.id || ref.hash !== p.packDigest) throw mismatch();
    verify(p);
  }
  const { required, nestedScopes } = methodEvidence(method, schedule.inputSnapshot);
  const type = journalType(method);
  if (type) {
    const ids = refs.reviewedJournals?.map(j => j.id) ?? [];
    if (!ids.length || new Set(ids).size !== ids.length) throw mismatch();
    const rows = await tx.groupJournal.findMany({ where: { scopeId, id: { in: ids }, journalType: type, currency: reportingCurrency, reviews: approved } });
    if (rows.length !== ids.length) throw mismatch();
    const totals = new Map<string, Decimal6>();
    for (const row of rows) {
      const lines = z.array(journalLine).min(2).safeParse(row.lines);
      if (!lines.success) throw mismatch();
      let debit = Decimal6.zero(), credit = Decimal6.zero();
      for (const line of lines.data) {
        const code = line.taxonomyCode.toUpperCase(), dr = Decimal6.from(line.debit), cr = Decimal6.from(line.credit);
        debit = debit.add(dr);
        credit = credit.add(cr);
        totals.set(code, (totals.get(code) ?? Decimal6.zero()).add(dr).subtract(cr));
      }
      if (!debit.equals(credit) || debit.toString() !== row.total.toFixed(6)) throw mismatch();
    }
    for (const [code, [, expected]] of required) {
      if (code === 'NCI') continue;
      // Bargain purchase is a journal credit and a positive rollforward disclosure.
      const signed = code === 'BARGAIN_PURCHASE' ? expected.neg() : expected;
      const actual = totals.get(code);
      if (!actual || !signed.eq(actual.toString())) throw mismatch();
    }
  } else if (method === 'NESTED_GROUP_V1') {
    if (refs.nestedScopes?.length !== nestedScopes.size) throw mismatch();
    for (const ref of refs.nestedScopes) {
      if (!nestedScopes.delete(ref.scopeVersionId) || ref.scopeVersionId === scopeId) throw mismatch();
      const source = await tx.consolidationScope.findFirst({ where: { id: ref.scopeVersionId, firmId: a.firmId, reportingCurrency }, include: { approval: true } });
      if (!source?.approval) throw mismatch();
      await groupAccess(tx, a, ctx.role, source.groupId);
      const report = await latestReport(tx, source, a);
      if (report.state !== 'CURRENT_APPROVED' || report.runId !== ref.runId || report.runHash !== ref.runHash) throw mismatch();
    }
  } else throw mismatch();
  return JSON.stringify({ Id: scopeId, GroupId: groupId, GroupRevision: groupRevision, Method: method,
    ReportingCurrency: reportingCurrency, ScheduleId: schedule.id, ScheduleDigest: schedule.inputDigest,
    SourceManifestDigest: schedule.sourceDigest, Components: pins.map(p => ({ Id: p.id, ClientId: p.clientId,
      PackageId: null, ExternalComponentPackId: p.packId, PackageHash: p.packageHash, Currency: p.pack?.reportingCurrency ?? p.currency })) });
}

export const reviewSchedule = (a: Actor, id: string) => scoped(a, async tx => {
  const s = await tx.advancedSchedule.findFirst({ where: { id, scope: { firmId: a.firmId } }, select: { scopeId: true } });
  if (!s) throw denied();
  return s.scopeId;
}, true, async (tx, ctx) => {
  if (!ctx.access.manage) throw denied();
  const schedule = await tx.advancedSchedule.findUniqueOrThrow({ where: { id }, include: { approval: true } });
  if (schedule.createdByUserId === a.userId || schedule.approval) throw invalid();
  await bind(tx, ctx, a, schedule);
  await tx.scheduleReview.create({ data: { scheduleId: id, actorId: a.userId } });
  await audit(tx, a, ctx.scope.id, 'schedule.approved', id);
  return { value: true };
});

export const runAdvanced = (a: Actor, scopeId: string) => scoped(a, scopeId, true, async (tx, ctx) => {
  if (!ctx.access.prepare) throw denied();
  check(ctx, true);
  const schedule = await tx.advancedSchedule.findFirst({ where: { scopeId, approval: { isNot: null } }, orderBy: [...newest] });
  if (!schedule) throw new UiError(400, 'gate.blocked', 'An approved schedule is required.');
  const inputManifest = await bind(tx, ctx, a, schedule), inputDigest = sha256(inputManifest);
  const result = calculateAdvanced(ctx.scope.method, schedule.inputSnapshot);
  const existing = await tx.advancedExecution.findUnique({ where: { scopeId_inputDigest: { scopeId, inputDigest } } });
  if (existing) return { value: existing.id };
  const execution = await tx.advancedExecution.create({ data: { scopeId, scheduleId: schedule.id, inputDigest,
    inputManifest, engineVersion, ...result, createdByUserId: a.userId } });
  await audit(tx, a, scopeId, 'execution.verified', execution.id);
  return { value: execution.id };
});

export const reviewExecution = (a: Actor, id: string) => scoped(a, async tx => {
  const e = await tx.advancedExecution.findFirst({ where: { id, scope: { firmId: a.firmId } }, select: { scopeId: true } });
  if (!e) throw denied();
  return e.scopeId;
}, true, async (tx, ctx) => {
  if (!ctx.access.manage) throw denied();
  const row = await tx.advancedExecution.findUniqueOrThrow({ where: { id }, include: { approval: true, schedule: { include: { approval: true } } } });
  if (row.createdByUserId === a.userId || row.approval) throw invalid();
  const manifest = await bind(tx, ctx, a, row.schedule);
  const result = calculateAdvanced(ctx.scope.method, row.schedule.inputSnapshot);
  if (!row.schedule.approval || row.engineVersion !== engineVersion || manifest !== row.inputManifest || sha256(manifest) !== row.inputDigest ||
      row.outputDigest !== result.outputDigest || row.outputManifest !== result.outputManifest ||
      row.comparativeStatementJson !== result.comparativeStatementJson || row.currentStatementJson !== result.currentStatementJson) throw stale();
  await tx.executionReview.create({ data: { executionId: id, actorId: a.userId } });
  await audit(tx, a, ctx.scope.id, 'execution.approved', id);
  return { value: true };
});
