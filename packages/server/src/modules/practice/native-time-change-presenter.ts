// Source 68b7367 PracticeTimeChangeQuery.cs: safe projection only, after current authorization.
export type NativeTimeChangeScope = {
  firmId: string; clientId: string; engagementId: string; workTaskId: string; workflowTaskBindingId: string | null; nativeTimeTaskId: string | null; ownerUserId: string;
};
export type NativeTimeLinkedEntry = NativeTimeChangeScope & { id: string };
export type NativeTimeChangeReceiptRow = {
  id: string; firmId: string; clientId: string; engagementId: string;
  sourceEntryId: string; resultEntryId: string; requestId: string; actorUserId: string; actorEpoch: bigint;
  actorName?: string | null;
  requestHash: string; kind: string; sourceRevision: bigint; resultRevision: bigint; reason: string | null;
  sourceStatus: string; resultStatus: string; beforeJson: unknown; sourceAfterJson: unknown; resultJson: unknown;
  createdAt: string;
};
export const nativeTimeChangeHistoryPageSize = 20;
const maxInt64 = 9_223_372_036_854_775_807n;
const scopeKeys = ['firmId','clientId','engagementId','workTaskId','workflowTaskBindingId','nativeTimeTaskId','ownerUserId'] as const;
const immutableKeys = [...scopeKeys, 'role','phase','riskArea','mappingVersionId','fsliCode','assigneeUserIdSnapshot',
  'narrativeVisibility','billable'] as const;
const temporalKeys = ['submissionRound', 'submittedAt', 'approvedAt', 'approvedByUserId', 'lastReturnReason', 'createdAt'] as const;
const valuesKeys = ['workDate','startMinute','durationMinutes','activity','narrative'] as const;
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const zero = '00000000-0000-0000-0000-000000000000';
const isGuid = (id: unknown): id is string => typeof id === 'string' && guid.test(id) && id !== zero;
const same = (a: Record<string, unknown>, b: Record<string, unknown>, keys: readonly string[]) => keys.every(k => a[k] === b[k]);
function isoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
function readSnapshot(input: unknown) {
  if (typeof input === 'string') {
    try { input = JSON.parse(input) as unknown; } catch { return null; }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const v = input as Record<string, unknown>;
  const { id, workDate, startMinute, durationMinutes, activity, narrative, revision, status, submissionRound } = v;
  if (!isGuid(id) || !scopeKeys.every(key => key === 'workflowTaskBindingId' || key === 'nativeTimeTaskId' ? v[key] === null || isGuid(v[key]) : isGuid(v[key])) ||
    !(v.workflowTaskBindingId === null ? v.nativeTimeTaskId === v.workTaskId : v.nativeTimeTaskId === null) || !isoDate(workDate) ||
    typeof startMinute !== 'number' || !Number.isInteger(startMinute) || startMinute < 0 || startMinute > 1439 ||
    typeof durationMinutes !== 'number' || !Number.isInteger(durationMinutes) || durationMinutes < 1 ||
    durationMinutes > 1440 || startMinute + durationMinutes > 1440 || typeof activity !== 'string' || !activity.trim() ||
    // Original drafts support 20,000 characters; a change may replace that text
    // with a shorter value, but must not lose the original history.
    activity.length > 20_000 || typeof narrative !== 'string' || narrative.length > 20_000 ||
    typeof revision !== 'string' || !/^[1-9]\d{0,18}$/.test(revision) || BigInt(revision) > maxInt64 ||
    typeof status !== 'string' || !['DRAFT','RETURNED','SUBMITTED','APPROVED','SUPERSEDED'].includes(status) ||
    typeof submissionRound !== 'number' || !Number.isInteger(submissionRound) || submissionRound < 0 ||
    submissionRound > 2_147_483_647 || v.narrativeVisibility !== 'INTERNAL' || v.billable !== false ||
    v.supersedesId !== null && !isGuid(v.supersedesId) ||
    v.correctionReason !== null && typeof v.correctionReason !== 'string' ||
    typeof v.role !== 'string' || typeof v.phase !== 'string' ||
    v.riskArea !== null && typeof v.riskArea !== 'string' || typeof v.createdAt !== 'string' || utcString(v.createdAt) === null ||
    v.mappingVersionId !== null && !isGuid(v.mappingVersionId) ||
    v.assigneeUserIdSnapshot !== null && !isGuid(v.assigneeUserIdSnapshot) ||
    v.fsliCode !== null && typeof v.fsliCode !== 'string') return null;
  return { v, id, revision: BigInt(revision), status, values: { workDate, startMinute, durationMinutes, activity, narrative } };
}
function utcString(input: Date | string) {
  if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input.toISOString();
  return /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(input) && !Number.isNaN(Date.parse(input)) ? input : null;
}

/** Caller must currently authorize exact INTERNAL owner/elevated scope and recheck it after the snapshot read. */
export function projectNativeTimeChangeReceipt(row: NativeTimeChangeReceiptRow, target: NativeTimeLinkedEntry,
  linked: ReadonlyMap<string, NativeTimeLinkedEntry>) {
  const before = readSnapshot(row.beforeJson), sourceAfter = readSnapshot(row.sourceAfterJson), result = readSnapshot(row.resultJson);
  const src = linked.get(row.sourceEntryId), dst = linked.get(row.resultEntryId);
  const createdAt = utcString(row.createdAt);
  if (!before || !sourceAfter || !result || result.values.narrative.length > 2_000 || !src || !dst || !createdAt ||
    ![row.id,row.requestId,row.actorUserId].every(isGuid) || !/^[0-9a-f]{64}$/.test(row.requestHash) ||
    row.actorEpoch < 0n || row.actorEpoch > maxInt64 || row.sourceRevision < 1n ||
    row.sourceRevision >= maxInt64 || row.resultRevision !== row.sourceRevision + 1n ||
    row.reason === null || !row.reason.trim() || row.reason.length > 2000 ||
    row.firmId !== target.firmId || row.clientId !== target.clientId || row.engagementId !== target.engagementId ||
    (target.id !== row.sourceEntryId && target.id !== row.resultEntryId) ||
    src.id !== row.sourceEntryId || dst.id !== row.resultEntryId ||
    !scopeKeys.every(k => target[k] === src[k] && target[k] === dst[k] && target[k] === before.v[k]) ||
    !same(before.v, sourceAfter.v, immutableKeys) || !same(before.v, result.v, immutableKeys) ||
    before.id !== row.sourceEntryId || sourceAfter.id !== row.sourceEntryId || result.id !== row.resultEntryId ||
    before.revision !== row.sourceRevision || result.revision !== row.resultRevision ||
    row.sourceStatus !== before.status || row.resultStatus !== result.status) return null;
  if (row.kind === 'EDIT_UNAPPROVED') {
    if (row.sourceEntryId !== row.resultEntryId || !['DRAFT','RETURNED'].includes(before.status) ||
        sourceAfter.status !== before.status || result.status !== before.status || sourceAfter.revision !== row.resultRevision ||
        !same(sourceAfter.v, result.v, valuesKeys) || !same(before.v, sourceAfter.v, temporalKeys) ||
        !same(before.v, result.v, temporalKeys) || !same(before.v, sourceAfter.v, ['supersedesId','correctionReason']) ||
        !same(before.v, result.v, ['supersedesId','correctionReason'])) return null;
  } else if (row.kind === 'CORRECT_APPROVED') {
    if (row.sourceEntryId === row.resultEntryId || before.status !== 'APPROVED' || sourceAfter.status !== 'SUPERSEDED' ||
        result.status !== 'DRAFT' || sourceAfter.revision !== row.sourceRevision || !same(before.v, sourceAfter.v, valuesKeys) ||
        !same(before.v, sourceAfter.v, temporalKeys) || !same(before.v, sourceAfter.v, ['supersedesId','correctionReason']) ||
        result.v.supersedesId !== row.sourceEntryId || result.v.correctionReason !== row.reason || result.v.submissionRound !== 0 ||
        result.v.submittedAt != null || result.v.approvedAt != null || result.v.approvedByUserId != null ||
        result.v.lastReturnReason != null) return null;
  } else return null;
  return {
    id: row.id, actorId: row.actorUserId, actorName: row.actorName ?? null, actorEpoch: row.actorEpoch.toString(),
    requestId: row.requestId, requestHash: row.requestHash, kind: row.kind,
    timeEntryId: row.sourceEntryId, resultTimeEntryId: row.resultEntryId,
    sourceRevision: row.sourceRevision.toString(), resultRevision: row.resultRevision.toString(), reason: row.reason, createdAt,
    before: before.values, after: result.values, sourceStatusBefore: before.status,
    sourceStatusAfter: sourceAfter.status, resultStatus: result.status,
  };
}

/** Takes at most 21 correctly scoped rows in PostgreSQL's exact (createdAt,id) descending order. */
export function projectNativeTimeChangePage(rows: readonly NativeTimeChangeReceiptRow[], target: NativeTimeLinkedEntry,
  linked: ReadonlyMap<string, NativeTimeLinkedEntry>) {
  const pageSize = nativeTimeChangeHistoryPageSize;
  if (rows.length > pageSize + 1 || new Set(rows.map(row => row.id)).size !== rows.length) return null;
  const hasMore = rows.length > pageSize;
  const items = [];
  for (const row of rows.slice(0, pageSize)) {
    const item = projectNativeTimeChangeReceipt(row, target, linked);
    if (item === null) return null;
    items.push(item);
  }
  return { items, pageSize, hasMore, nextCursor: hasMore ? items.at(-1)?.id ?? null : null };
}

/** Caller queries by exact authenticated actor/request key and rechecks scope after reading. */
export function projectNativeTimeChangeLookup(row: NativeTimeChangeReceiptRow | null,
  target: NativeTimeLinkedEntry, linked: ReadonlyMap<string, NativeTimeLinkedEntry>,
  actor: { firmId: string; userId: string; epoch: bigint }, requestId: string) {
  if (actor.firmId !== target.firmId || !isGuid(requestId)) return { ok: false, code: 'gate.blocked' } as const;
  if (!row || row.sourceEntryId !== target.id && row.resultEntryId !== target.id)
    return { ok: true, value: { found: false, receipt: null } } as const;
  if (row.actorUserId !== actor.userId || row.firmId !== actor.firmId || row.requestId !== requestId)
    return { ok: false, code: 'gate.blocked' } as const;
  if (row.actorEpoch !== actor.epoch) return { ok: false, code: 'generation.stale' } as const;
  const receipt = projectNativeTimeChangeReceipt(row, target, linked);
  return receipt === null ? { ok: false, code: 'gate.blocked' } as const :
    { ok: true, value: { found: true, receipt } } as const;
}
