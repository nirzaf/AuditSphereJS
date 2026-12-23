import { createHash } from 'node:crypto';
import { db } from '../../platform/db.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { lockClient, lockFirm, refusal } from './billing.js';
import {
  BUDGET_DRAFT, BUDGET_PHASES, BUDGET_UNASSIGNED, approveBudgetIn, approvedBudgetCards, budgetEngagement, forecastCostMinor,
  holdsBudgetAuthority, moneyText, parseVersion, reviseBudgetIn, sumText, totalText, type BudgetLineRequest,
} from './engagement-budgets.js';
import { uuidv7 } from '../../platform/uuid.js';

/**
 * Reviewed budget preparation and approval (source BudgetPreparationWorkspace and BudgetApprovalWorkspace, docs/parity
 * D-P50). A preview names the exact lines, approved rate snapshots and the state they were reviewed against; the command
 * runs only while that state still holds and leaves an append-only receipt its actor can recover after a lost response.
 * Hashes bind the actor's session generation in place of the source session epoch (D-P30). Nothing retries itself.
 */
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId' | 'generation'>;

const HASH = /^[0-9a-f]{64}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const CONTROL = /\p{Cc}/u;
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const field = (body: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(body).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
};
const requestGuid = (value: unknown) =>
  typeof value === 'string' && GUID.test(value) && value !== EMPTY_GUID ? value.toLowerCase() : null;
const hashText = (value: unknown) => (typeof value === 'string' && HASH.test(value) ? value : null);

export type BudgetPreparationFields = { currency: string; expectedVersion: string; lines: BudgetLineRequest[] };
export type BudgetApprovalFields = { budgetId: string; expectedVersion: string };
type Envelope<F> = { requestId: string | null; fields: F | null; requestHash: string | null; reviewBasis: string | null; reviewed: boolean };

function envelope<F>(body: unknown, canonical: (raw: unknown) => F | null): Envelope<F> {
  const input = record(body) ?? {};
  return {
    requestId: requestGuid(field(input, 'requestId')), fields: canonical(field(input, 'fields')),
    requestHash: hashText(field(input, 'requestHash')), reviewBasis: hashText(field(input, 'reviewBasis')),
    reviewed: field(input, 'reviewed') === true,
  };
}

/** Source BudgetPreparationWorkspace.Canonical: bounded, normalized and unique lines and a current revision. */
export function canonicalPreparationFields(raw: unknown): BudgetPreparationFields | null {
  const f = record(raw);
  if (!f) return null;
  const currencyRaw = field(f, 'currency');
  const version = parseVersion(field(f, 'expectedVersion'));
  const lines = field(f, 'lines');
  if (typeof currencyRaw !== 'string' || version === null || !Array.isArray(lines) || lines.length < 1 || lines.length > 200) return null;
  const currency = currencyRaw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const keys = new Set<string>();
  const result: BudgetLineRequest[] = [];
  for (const rawLine of lines) {
    const l = record(rawLine);
    if (!l) return null;
    const role = field(l, 'role');
    const activity = field(l, 'activity');
    const minutes = field(l, 'forecastMinutes');
    const phaseRaw = field(l, 'phase') ?? null;
    const riskRaw = field(l, 'riskArea') ?? null;
    if (typeof role !== 'string' || typeof activity !== 'string' || role.trim() === '' || activity.trim() === '' ||
        role.trim().length > 50 || activity.trim().length > 50 || CONTROL.test(role) || CONTROL.test(activity) ||
        typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 10_000_000 ||
        (phaseRaw !== null && typeof phaseRaw !== 'string') || (riskRaw !== null && typeof riskRaw !== 'string') ||
        (typeof riskRaw === 'string' && (riskRaw.length > 120 || CONTROL.test(riskRaw))))
      return null;
    const phase = phaseRaw === null || phaseRaw.trim() === '' ? BUDGET_UNASSIGNED : phaseRaw.trim().toUpperCase();
    if (phase !== BUDGET_UNASSIGNED && !(BUDGET_PHASES as readonly string[]).includes(phase)) return null;
    const riskArea = riskRaw === null || riskRaw.trim() === '' ? null : riskRaw.trim();
    const key = [role.trim(), activity.trim(), phase, riskArea ?? ''].join('\n').toUpperCase();
    if (keys.has(key)) return null;
    keys.add(key);
    result.push({ role: role.trim(), activity: activity.trim(), forecastMinutes: minutes, phase: phase === BUDGET_UNASSIGNED ? null : phase, riskArea });
  }
  return { currency, expectedVersion: version.toString(), lines: result };
}

/** Source BudgetApprovalWorkspace.Canonical: the exact draft and a positive version. */
export function canonicalApprovalFields(raw: unknown): BudgetApprovalFields | null {
  const f = record(raw);
  if (!f) return null;
  const budgetId = requestGuid(field(f, 'budgetId'));
  const version = parseVersion(field(f, 'expectedVersion'));
  return budgetId !== null && version !== null && version > 0n ? { budgetId, expectedVersion: version.toString() } : null;
}

const prepUnavailable = () => refusal('scope.denied', 'Budget preparation is unavailable.');
const approvalUnavailable = () => refusal('scope.denied', 'Budget approval is unavailable.');

async function authorized(client: Parameters<typeof budgetEngagement>[0], actor: Actor, engagementId: string) {
  const engagement = await budgetEngagement(client, actor.firmId, engagementId);
  return engagement !== null && (await holdsBudgetAuthority(client, actor, engagement));
}
/** Source CanPrepareBudget on the planning workspace. */
export const canPrepareBudget = (actor: Actor, engagementId: string) => authorized(db, actor, engagementId);

type Client = Parameters<typeof budgetEngagement>[0];
const clientGeneration = async (client: Client, firmId: string, clientId: string) =>
  (await client.client.findFirst({ where: { id: clientId, firmId }, select: { inputGeneration: true } }))?.inputGeneration ?? null;

// ---- Preparation ----

const preparationHash = (a: Actor, id: string, requestId: string, fields: BudgetPreparationFields) =>
  sha256({ firmId: a.firmId, userId: a.userId, generation: a.generation, engagementId: id, requestId, action: 'BUDGET_PREPARATION', fields });

async function preparationPreviewIn(client: Client, a: Actor, id: string, requestId: string, fields: BudgetPreparationFields) {
  const engagement = await budgetEngagement(client, a.firmId, id);
  if (!engagement) throw prepUnavailable();
  const generation = await clientGeneration(client, a.firmId, engagement.clientId);
  const latest = await client.engagementBudget.findFirst({
    where: { firmId: a.firmId, engagementId: id }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true },
  });
  if (generation === null) throw prepUnavailable();
  if (fields.expectedVersion !== (latest?.version ?? 0n).toString()) throw refusal('revision.stale', 'Budget changed. Refresh before review.');
  const lines = [];
  const costs: bigint[] = [];
  const cards = await approvedBudgetCards(client, a.firmId, fields.lines, fields.currency);
  for (const [index, l] of fields.lines.entries()) {
    const card = cards[index];
    if (!card) throw refusal('time.rate-missing', 'An approved rate card is required for every line.');
    const cost = forecastCostMinor(l.forecastMinutes, card.ratePerHour);
    costs.push(cost);
    lines.push({
      role: l.role, activity: l.activity, phase: l.phase ?? BUDGET_UNASSIGNED, riskArea: l.riskArea, forecastMinutes: l.forecastMinutes,
      rateCardId: card.id, ratePerHour: moneyText(card.ratePerHour), forecastCost: totalText([cost]),
    });
  }
  const requestHash = preparationHash(a, id, requestId, fields);
  const reviewBasis = sha256({
    firmId: a.firmId, userId: a.userId, generation: a.generation, engagementId: id, engagementGeneration: engagement.version,
    engagementState: engagement.state, clientGeneration: generation.toString(), latestId: latest?.id ?? null,
    latestState: latest?.status ?? null, fields, lines,
  });
  if (!(await holdsBudgetAuthority(client, a, engagement))) throw prepUnavailable();
  return { engagementId: id, requestId, requestHash, reviewBasis, fields, lines, forecastCost: totalText(costs) };
}
export type BudgetPreparationPreview = Awaited<ReturnType<typeof preparationPreviewIn>>;

const invalidPreparation = () => refusal('request.invalid', 'Enter bounded budget lines and a current revision.');

/** Source BudgetPreparationWorkspace.PreviewAsync. */
export async function previewBudgetPreparation(a: Actor, id: string, body: unknown): Promise<BudgetPreparationPreview> {
  if (!(await authorized(db, a, id))) throw prepUnavailable();
  const r = envelope(body, canonicalPreparationFields);
  if (r.requestId === null || r.fields === null) throw invalidPreparation();
  return preparationPreviewIn(db, a, id, r.requestId, r.fields);
}

type ReceiptRow = {
  id: string; budgetId: string; engagementId: string; actorId: string; requestId: string; requestHash: string; reviewBasis: string;
  previewJson: string; createdAt: Date;
};
const receiptView = (row: ReceiptRow) => ({
  id: row.id, budgetId: row.budgetId, engagementId: row.engagementId, actorId: row.actorId, requestId: row.requestId,
  requestHash: row.requestHash, reviewBasis: row.reviewBasis, preview: JSON.parse(row.previewJson) as unknown, createdAt: row.createdAt.toISOString(),
});
export type BudgetReceipt = ReturnType<typeof receiptView>;

async function lockActor(tx: Client, a: Actor) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${a.userId}::uuid FOR SHARE`;
}

/** Source BudgetPreparationWorkspace.ExecuteAsync: prepares the reviewed draft once and returns its retained receipt. */
export async function executeBudgetPreparation(a: Actor, id: string, body: unknown): Promise<BudgetReceipt> {
  if (!(await authorized(db, a, id))) throw prepUnavailable();
  const r = envelope(body, canonicalPreparationFields);
  if (!r.reviewed || r.requestId === null || r.fields === null || r.requestHash === null || r.reviewBasis === null ||
      r.requestHash !== preparationHash(a, id, r.requestId, r.fields))
    throw refusal('request.invalid', 'Preview and confirm the exact budget preparation.');
  const { requestId, fields, requestHash, reviewBasis } = r;
  return db.$transaction(async tx => {
    await lockFirm(tx, a.firmId);
    const engagement = await budgetEngagement(tx, a.firmId, id);
    if (!engagement) throw prepUnavailable();
    await lockClient(tx, a.firmId, engagement.clientId);
    await lockActor(tx, a);
    if (!(await holdsBudgetAuthority(tx, a, engagement))) throw prepUnavailable();
    const prior = await tx.budgetPreparation.findUnique({ where: { firmId_actorId_requestId: { firmId: a.firmId, actorId: a.userId, requestId } } });
    if (prior) {
      if (prior.engagementId !== id || prior.requestHash !== requestHash)
        throw refusal('idempotency.conflict', 'A changed budget intent cannot reuse the request.');
      if (!(await holdsBudgetAuthority(tx, a, engagement))) throw prepUnavailable();
      return receiptView(prior);
    }
    const preview = await preparationPreviewIn(tx, a, id, requestId, fields);
    if (preview.reviewBasis !== reviewBasis) throw refusal('revision.stale', 'Budget context or approved rates changed. Review again.');
    const saved = await reviseBudgetIn(tx, a, id, fields.currency, fields.lines, BigInt(fields.expectedVersion));
    const row = await tx.budgetPreparation.create({
      data: {
        id: uuidv7(), firmId: a.firmId, engagementId: id, budgetId: saved.id, actorId: a.userId, actorGeneration: a.generation,
        requestId, requestHash, reviewBasis, previewJson: JSON.stringify(preview), createdAt: saved.createdAt,
      },
    });
    if (!(await holdsBudgetAuthority(tx, a, engagement))) throw prepUnavailable();
    return receiptView(row);
  });
}

/** Source LookupAsync: the actor's own receipt for a request, only for its exact request hash. */
async function lookup(a: Actor, id: string, requestIdRaw: string, hashRaw: unknown, kind: 'preparation' | 'approval') {
  const unavailable = kind === 'preparation' ? prepUnavailable : approvalUnavailable;
  const requestId = requestGuid(requestIdRaw);
  const hash = hashText(hashRaw);
  if (!(await authorized(db, a, id)) || requestId === null || hash === null) throw unavailable();
  return db.$transaction(async tx => {
    // Wait for the publication lock, so absence is definitive only after an in-flight writer finishes.
    await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${a.firmId}::uuid FOR SHARE`;
    const where = { firmId_actorId_requestId: { firmId: a.firmId, actorId: a.userId, requestId } };
    const row = kind === 'preparation' ? await tx.budgetPreparation.findUnique({ where }) : await tx.budgetApproval.findUnique({ where });
    if (row && (row.engagementId !== id || row.requestHash !== hash))
      throw refusal('idempotency.conflict', kind === 'preparation' ? 'This reference belongs to another budget intent.' : 'This reference belongs to another approval.');
    if (!(await authorized(tx, a, id))) throw unavailable();
    return { found: row !== null, receipt: row ? receiptView(row) : null };
  });
}
export const lookupBudgetPreparation = (a: Actor, id: string, requestId: string, hash: unknown) => lookup(a, id, requestId, hash, 'preparation');

// ---- Approval ----

const approvalHash = (a: Actor, id: string, requestId: string, fields: BudgetApprovalFields) =>
  sha256({ firmId: a.firmId, userId: a.userId, generation: a.generation, engagementId: id, requestId, action: 'BUDGET_APPROVAL', fields });

/** Source PlanningDraftLine order and shape, shared with the planning workspace draft so a review compares exactly. */
export async function draftLines(client: Client, firmId: string, budgetId: string, take: number) {
  const rows = await client.budgetLine.findMany({
    where: { firmId, budgetId }, orderBy: [{ phase: 'asc' }, { role: 'asc' }, { activity: 'asc' }, { id: 'asc' }], take,
  });
  return {
    rows,
    lines: rows.map(l => ({ role: l.role, activity: l.activity, phase: l.phase, riskArea: l.riskArea, minutes: l.forecastMinutes, cost: moneyText(l.forecastCost) })),
  };
}

async function approvalPreviewIn(client: Client, a: Actor, id: string, requestId: string, fields: BudgetApprovalFields) {
  const engagement = await budgetEngagement(client, a.firmId, id);
  if (!engagement) throw approvalUnavailable();
  const generation = await clientGeneration(client, a.firmId, engagement.clientId);
  const budget = await client.engagementBudget.findFirst({ where: { firmId: a.firmId, engagementId: id }, orderBy: { version: 'desc' } });
  if (generation === null || !budget) throw approvalUnavailable();
  if (budget.id !== fields.budgetId || budget.version.toString() !== fields.expectedVersion || budget.status !== BUDGET_DRAFT)
    throw refusal('revision.stale', 'The draft changed. Refresh and review again.');
  if (budget.createdByUserId === a.userId)
    throw refusal('protected-state.denied', 'A different authorized practitioner must approve this draft.');
  const { rows, lines } = await draftLines(client, a.firmId, budget.id, 201);
  if (rows.length < 1 || rows.length > 200) throw refusal('gate.blocked', 'The draft has unsupported lines.');
  const requestHash = approvalHash(a, id, requestId, fields);
  const reviewBasis = sha256({
    firmId: a.firmId, userId: a.userId, generation: a.generation, engagementId: id, engagementGeneration: engagement.version,
    engagementState: engagement.state, clientGeneration: generation.toString(), fields, currency: budget.currency,
    createdByUserId: budget.createdByUserId, createdAt: budget.createdAt.toISOString(), lines,
  });
  if (!(await holdsBudgetAuthority(client, a, engagement))) throw approvalUnavailable();
  return {
    engagementId: id, requestId, requestHash, reviewBasis, fields, currency: budget.currency, lines,
    forecastCost: sumText(rows.map(r => r.forecastCost)), engagementGeneration: String(engagement.version), clientGeneration: generation.toString(),
  };
}
export type BudgetApprovalPreview = Awaited<ReturnType<typeof approvalPreviewIn>>;

/** Source BudgetApprovalWorkspace.PreviewAsync. */
export async function previewBudgetApproval(a: Actor, id: string, body: unknown): Promise<BudgetApprovalPreview> {
  if (!(await authorized(db, a, id))) throw approvalUnavailable();
  const r = envelope(body, canonicalApprovalFields);
  if (r.requestId === null || r.fields === null) throw refusal('request.invalid', 'Select the exact current draft budget.');
  return approvalPreviewIn(db, a, id, r.requestId, r.fields);
}

/** Source BudgetApprovalWorkspace.ExecuteAsync: an independent approval once, with its retained receipt. */
export async function executeBudgetApproval(a: Actor, id: string, body: unknown): Promise<BudgetReceipt> {
  if (!(await authorized(db, a, id))) throw approvalUnavailable();
  const r = envelope(body, canonicalApprovalFields);
  if (!r.reviewed || r.requestId === null || r.fields === null || r.requestHash === null || r.reviewBasis === null ||
      r.requestHash !== approvalHash(a, id, r.requestId, r.fields))
    throw refusal('request.invalid', 'Preview and confirm the exact budget approval.');
  const { requestId, fields, requestHash, reviewBasis } = r;
  return db.$transaction(async tx => {
    await lockFirm(tx, a.firmId);
    const engagement = await budgetEngagement(tx, a.firmId, id);
    if (!engagement) throw approvalUnavailable();
    await lockClient(tx, a.firmId, engagement.clientId);
    await lockActor(tx, a);
    if (!(await holdsBudgetAuthority(tx, a, engagement))) throw approvalUnavailable();
    const prior = await tx.budgetApproval.findUnique({ where: { firmId_actorId_requestId: { firmId: a.firmId, actorId: a.userId, requestId } } });
    if (prior) {
      if (prior.engagementId !== id || prior.requestHash !== requestHash)
        throw refusal('idempotency.conflict', 'A changed approval cannot reuse the request.');
      if (!(await holdsBudgetAuthority(tx, a, engagement))) throw approvalUnavailable();
      return receiptView(prior);
    }
    const preview = await approvalPreviewIn(tx, a, id, requestId, fields);
    if (preview.reviewBasis !== reviewBasis) throw refusal('revision.stale', 'Approval context changed. Review again.');
    const { approvedAt } = await approveBudgetIn(tx, a, fields.budgetId);
    const row = await tx.budgetApproval.create({
      data: {
        id: uuidv7(), firmId: a.firmId, engagementId: id, budgetId: fields.budgetId, actorId: a.userId, actorGeneration: a.generation,
        requestId, requestHash, reviewBasis, previewJson: JSON.stringify(preview), createdAt: approvedAt,
      },
    });
    if (!(await holdsBudgetAuthority(tx, a, engagement))) throw approvalUnavailable();
    return receiptView(row);
  });
}

export const lookupBudgetApproval = (a: Actor, id: string, requestId: string, hash: unknown) => lookup(a, id, requestId, hash, 'approval');
