import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import type { Capability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { acceptanceQuestionBanks, acceptanceTemplates, type AcceptanceBank } from './acceptance-questions.js';
import { parseRuleDocument, ruleSetCovers, type ScoringRuleDocument } from './acceptance-rules.js';
import { acceptanceAuthorityFor, acceptanceStaffActive } from './client-acceptance-ui.js';

/**
 * Firm acceptance scoring rules (source AcceptanceScoringService; docs/parity C06, D-P9):
 * GET /api/ui/acceptance/scoring/{bank}, POST .../{bank}/revisions and
 * POST /api/ui/acceptance/scoring/revisions/{id}/decision.
 *
 * Managers and Partners firm-wide draft immutable rule revisions for an active questionnaire version;
 * only an independent Partner approval makes one count in evaluations, and only the approved revision can
 * be retired. No default rule set is seeded or implied. Authority follows D-P9: drafting and reading need
 * firm-wide RISK_MANAGE (the source's Partner or Manager), deciding needs firm-wide RISK_PARTNER_CLEAR.
 */
const INVALID = 'acceptance.scoring.invalid';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY = '00000000-0000-0000-0000-000000000000';
const MAX_JSON = 100_000;
const RANGE = 1_000_000n * 1_000_000n; // ±1,000,000 in Decimal6 minor units

/** The source's UI status mapping (StatusFor), always with a message. */
function failure(code: string, message: string): UiError {
  return new UiError(code === 'scope.denied' ? 403 : code === 'idempotency.conflict' ? 409 : 400, code, message);
}
const denied = () => failure('scope.denied', 'Access denied.');
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const field = (record: Record<string, unknown>, name: string): unknown => {
  const key = Object.keys(record).find(k => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : record[key];
};
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const requestId = (value: unknown): string | null =>
  typeof value === 'string' && GUID.test(value) && value !== EMPTY ? value.toLowerCase() : null;
/** Source ValidText: present, bounded and free of control characters. */
const validText = (value: unknown, maximum: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum && ![...value].some(c => {
    const n = c.charCodeAt(0);
    return n < 32 || (n >= 127 && n < 160);
  });
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const manage: Capability = 'RISK_MANAGE';
const approve: Capability = 'RISK_PARTNER_CLEAR';
async function authorized(actor: StaffSessionActor, capability: Capability, client: Prisma.TransactionClient | typeof db = db) {
  return (await acceptanceStaffActive(client, actor.userId)) && (await acceptanceAuthorityFor(actor, capability, null, client));
}
/** Source LockFirmWriteAsync: serializes scoring writes per firm. */
async function lockFirm(tx: Prisma.TransactionClient, actor: StaffSessionActor) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
  return rows.length === 1;
}

/** Active questionnaire versions per bank (the source's IsActive templates). */
const activeVersions = (bank: AcceptanceBank): string[] => [acceptanceTemplates[bank].version];
const questions = (bank: AcceptanceBank, templateVersion: string) =>
  activeVersions(bank).includes(templateVersion) ? acceptanceQuestionBanks[bank] : [];

/** Source Canonical: question codes trimmed and upper-cased in code order, bands in range order. */
function canonical(rules: ScoringRuleDocument): ScoringRuleDocument {
  return {
    schemaVersion: rules.schemaVersion,
    // The source orders by the untrimmed code, so a padded code changed the stored order and digest;
    // here the order is taken after trimming, so the same rules always have one canonical form.
    questions: rules.questions
      .map(x => ({ ...x, questionCode: x.questionCode.trim().toUpperCase() }))
      .sort((a, b) => ordinal(a.questionCode, b.questionCode)),
    bands: [...rules.bands]
      .sort((a, b) => a.minimum.compare(b.minimum) || a.maximum.compare(b.maximum))
      .map(x => ({ ...x, status: x.status.trim().toUpperCase() })),
  };
}
const inRange = (value: { minor: bigint }) => value.minor >= -RANGE && value.minor <= RANGE;
/** Decimal as a JSON number in its shortest exact form; values carry at most six decimals. */
function number(value: { toFixed(scale?: number): string }): string {
  const text = value.toFixed(6);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}
/** The stored rule document, camelCase as the source writes it, with exact decimal text. */
function serialize(rules: ScoringRuleDocument): string {
  const q = rules.questions.map(x =>
    `{"questionCode":${JSON.stringify(x.questionCode)},"yes":${number(x.yes)},"no":${number(x.no)},"notApplicable":${number(x.notApplicable)},"answered":${number(x.answered)}}`);
  const b = rules.bands.map(x => `{"minimum":${number(x.minimum)},"maximum":${number(x.maximum)},"status":${JSON.stringify(x.status)}}`);
  return `{"schemaVersion":${rules.schemaVersion},"questions":[${q.join(',')}],"bands":[${b.join(',')}]}`;
}
/** Source ValidValues and ValidDocumentAsync. */
function validDocument(bank: AcceptanceBank, templateVersion: string, rules: ScoringRuleDocument): boolean {
  if (!validText(templateVersion, 50) || rules.questions.length === 0 || rules.questions.length > 200 || rules.bands.length < 3 || rules.bands.length > 100) return false;
  if (!rules.questions.every(x => validText(x.questionCode, 50) && inRange(x.yes) && inRange(x.no) && inRange(x.notApplicable) && inRange(x.answered))) return false;
  if (!rules.bands.every(x => inRange(x.minimum) && inRange(x.maximum))) return false;
  const statuses = new Set(rules.bands.map(x => x.status));
  if (statuses.size !== 3 || !['RED', 'AMBER', 'GREEN'].every(s => statuses.has(s))) return false;
  const banks = questions(bank, templateVersion);
  return banks.length > 0 && ruleSetCovers(banks, rules);
}

type RevisionRow = {
  id: string; bank: string; templateVersion: string; revision: number; requestId: string; createdByUserId: string;
  rulesJson: string; rulesSha256: string; createdAt: Date;
};
type DecisionRow = { id: string; revisionId: string; decision: string; requestId: string; rationale: string; decidedByUserId: string; decidedAt: Date };

/** Source LatestDecisionAsync: the newest decision on any revision of one bank and version. */
async function latestDecision(client: Prisma.TransactionClient | typeof db, firmId: string, bank: string, templateVersion: string) {
  const latest = await client.acceptanceScoringRuleSetDecision.findFirst({
    where: { firmId, revision: { bank, templateVersion } },
    orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
    include: { revision: true },
  });
  return latest ? { revision: latest.revision as RevisionRow, decision: latest as DecisionRow } : null;
}

/** POST /api/ui/acceptance/scoring/{bank}/revisions → { value: revisionId } (source CreateRevisionAsync). */
export async function createScoringRevision(actor: StaffSessionActor, bank: string, payload: unknown): Promise<{ value: string }> {
  const body = record(payload);
  const id = requestId(body ? field(body, 'requestId') : undefined);
  const templateVersion = body ? field(body, 'templateVersion') : undefined;
  const raw = body ? record(field(body, 'rules')) : null;
  const rawQuestions = raw ? field(raw, 'questions') : undefined, rawBands = raw ? field(raw, 'bands') : undefined;
  if (!id || !raw || !Array.isArray(rawQuestions) || !Array.isArray(rawBands) ||
      rawQuestions.length === 0 || rawQuestions.length > 200 || rawBands.length < 3 || rawBands.length > 100 ||
      rawQuestions.some(x => x === null) || rawBands.some(x => x === null) ||
      (bank !== 'CE' && bank !== 'RV') || !validText(templateVersion, 50))
    throw failure(INVALID, 'Provide a questionnaire bank, active version, scoring rules and request identity.');
  if (!(await authorized(actor, manage))) throw denied();
  const parsed = parseRuleDocument(raw);
  const rules = parsed ? canonical(parsed) : null;
  if (!rules || !validDocument(bank, templateVersion, rules))
    throw failure(INVALID, 'Rules must cover every question and define non-overlapping Red, Amber and Green score bands.');
  const json = serialize(rules);
  if (json.length > MAX_JSON) throw failure(INVALID, 'The complete scoring rule document exceeds the supported size.');
  const digest = sha256(json);
  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor))) throw denied();
    if (!(await authorized(actor, manage, tx))) throw denied();
    const existing = await tx.acceptanceScoringRuleSetRevision.findUnique({ where: { firmId_requestId: { firmId: actor.firmId, requestId: id } } });
    if (existing) {
      if (existing.createdByUserId === actor.userId && existing.rulesSha256 === digest && existing.bank === bank && existing.templateVersion === templateVersion)
        return { value: existing.id };
      throw failure('idempotency.conflict', 'This request identity is already bound to different scoring rules.');
    }
    const latest = await tx.acceptanceScoringRuleSetRevision.aggregate({
      where: { firmId: actor.firmId, bank, templateVersion }, _max: { revision: true },
    });
    const row = await tx.acceptanceScoringRuleSetRevision.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, bank, templateVersion, revision: (latest._max.revision ?? 0) + 1,
        rulesJson: json, rulesSha256: digest, requestId: id, createdByUserId: actor.userId, createdAt: new Date(),
      },
      select: { id: true },
    });
    if (!(await authorized(actor, manage, tx))) throw denied();
    return { value: row.id };
  });
}

/** POST /api/ui/acceptance/scoring/revisions/{id}/decision → { value: decisionId } (source DecideRevisionAsync). */
export async function decideScoringRevision(actor: StaffSessionActor, revisionId: string, payload: unknown): Promise<{ value: string }> {
  const body = record(payload);
  const id = requestId(body ? field(body, 'requestId') : undefined);
  const rawDecision = body ? field(body, 'decision') : undefined, rawRationale = body ? field(body, 'rationale') : undefined;
  const decision = typeof rawDecision === 'string' ? rawDecision.trim().toUpperCase() : null;
  const rationale = typeof rawRationale === 'string' ? rawRationale.trim() : null;
  if (!id || revisionId === EMPTY || (decision !== 'APPROVE' && decision !== 'RETIRE') || !validText(rationale, 2000))
    throw failure(INVALID, 'Provide a valid rule revision, Partner decision, rationale and request identity.');
  if (!(await authorized(actor, approve))) throw denied();
  return db.$transaction(async tx => {
    if (!(await lockFirm(tx, actor))) throw denied();
    if (!(await authorized(actor, approve, tx))) throw denied();
    const revision = await tx.acceptanceScoringRuleSetRevision.findUnique({ where: { firmId_id: { firmId: actor.firmId, id: revisionId } } });
    if (!revision) throw failure('scope.denied', 'Scoring revision unavailable.');
    const requestHash = sha256(JSON.stringify({
      firmId: actor.firmId, userId: actor.userId, sessionEpoch: actor.generation, requestId: id, id: revision.id, decision, rationale,
    }));
    const prior = await tx.acceptanceScoringRuleSetDecision.findUnique({ where: { firmId_requestId: { firmId: actor.firmId, requestId: id } } });
    if (prior) {
      if (prior.requestSha256 === requestHash) return { value: prior.id };
      throw failure('idempotency.conflict', 'This request identity is already bound to another scoring decision.');
    }
    const decided = (await tx.acceptanceScoringRuleSetDecision.count({ where: { firmId: actor.firmId, revisionId: revision.id } })) > 0;
    const newest = (await tx.acceptanceScoringRuleSetRevision.aggregate({
      where: { firmId: actor.firmId, bank: revision.bank, templateVersion: revision.templateVersion }, _max: { revision: true },
    }))._max.revision;
    const active = await latestDecision(tx, actor.firmId, revision.bank, revision.templateVersion);
    if (decision === 'APPROVE' && (revision.createdByUserId === actor.userId || decided || newest !== revision.revision))
      throw failure('gate.blocked', revision.createdByUserId === actor.userId
        ? 'A Partner cannot approve scoring rules they authored.'
        : 'Only the latest unreviewed scoring revision can be approved; create a replacement revision first.');
    if (decision === 'RETIRE' && (active?.revision.id !== revision.id || active.decision.decision !== 'APPROVE'))
      throw failure('gate.blocked', 'Only the currently approved scoring revision can be retired.');
    const row = await tx.acceptanceScoringRuleSetDecision.create({
      data: {
        id: randomUUID(), firmId: actor.firmId, revisionId: revision.id, decision, requestId: id, requestSha256: requestHash,
        rationale: rationale!, decidedByUserId: actor.userId, decidedAt: new Date(),
      },
      select: { id: true },
    });
    if (!(await authorized(actor, approve, tx))) throw denied();
    return { value: row.id };
  });
}

export type ScoringRevisionView = {
  id: string; bank: string; templateVersion: string; revision: number; requestId: string; createdByUserId: string; createdBy: string;
  rulesJson: string; rulesSha256: string; status: string; decisionRationale: string | null; decisionRequestId: string | null;
  decidedBy: string | null; decidedAt: string | null;
};

/** GET /api/ui/acceptance/scoring/{bank} → { revisions, active } (source GetAsync). */
export async function acceptanceScoringWorkspace(actor: StaffSessionActor, rawBank: string): Promise<{ revisions: ScoringRevisionView[]; active: ScoringRevisionView | null }> {
  const bank = rawBank.trim().toUpperCase();
  if (bank !== 'CE' && bank !== 'RV') throw failure(INVALID, 'Select CE or RV.');
  if (!(await authorized(actor, manage))) throw failure('scope.denied', 'Scoring rules unavailable.');
  const versions = activeVersions(bank);
  const rows = await db.acceptanceScoringRuleSetRevision.findMany({
    where: { firmId: actor.firmId, bank, templateVersion: { in: versions } },
    orderBy: [{ templateVersion: 'desc' }, { revision: 'desc' }], take: 20,
  });
  const actives: { revision: RevisionRow; decision: DecisionRow }[] = [];
  for (const version of versions) {
    const latest = await latestDecision(db, actor.firmId, bank, version);
    if (latest?.decision.decision === 'APPROVE') actives.push(latest);
  }
  const ids = [...new Set([...rows.map(x => x.id), ...actives.map(x => x.revision.id)])];
  const decisions = await db.acceptanceScoringRuleSetDecision.findMany({
    where: { firmId: actor.firmId, revisionId: { in: ids } }, orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
  });
  const latestPerRevision = new Map<string, DecisionRow>();
  for (const d of decisions) if (!latestPerRevision.has(d.revisionId)) latestPerRevision.set(d.revisionId, d);
  const userIds = [...new Set([...rows.map(x => x.createdByUserId), ...actives.map(x => x.revision.createdByUserId), ...decisions.map(x => x.decidedByUserId)])];
  // Names come only from users of the session firm, so no other firm's user is named.
  const users = await db.user.findMany({
    where: { id: { in: userIds }, OR: [{ grants: { some: { firmId: actor.firmId } } }, { memberships: { some: { firmId: actor.firmId } } }] },
    select: { id: true, displayName: true, email: true },
  });
  const names = new Map(users.map(u => [u.id, u.displayName ?? u.email]));
  const name = (userId: string) => names.get(userId) || 'User unavailable';
  const view = (revision: RevisionRow, given?: DecisionRow): ScoringRevisionView => {
    const decision = given ?? latestPerRevision.get(revision.id);
    return {
      id: revision.id, bank: revision.bank, templateVersion: revision.templateVersion, revision: revision.revision, requestId: revision.requestId,
      createdByUserId: revision.createdByUserId, createdBy: name(revision.createdByUserId), rulesJson: revision.rulesJson, rulesSha256: revision.rulesSha256,
      status: decision?.decision ?? 'DRAFT', decisionRationale: decision?.rationale ?? null, decisionRequestId: decision?.requestId ?? null,
      decidedBy: decision ? name(decision.decidedByUserId) : null, decidedAt: decision?.decidedAt.toISOString() ?? null,
    };
  };
  const activeViews = actives.map(x => view(x.revision, x.decision))
    .sort((a, b) => ordinal(b.templateVersion, a.templateVersion) || b.revision - a.revision);
  if (!(await authorized(actor, manage))) throw failure('scope.denied', 'Scoring rules unavailable.');
  return { revisions: rows.map(x => view(x)), active: activeViews[0] ?? null };
}
