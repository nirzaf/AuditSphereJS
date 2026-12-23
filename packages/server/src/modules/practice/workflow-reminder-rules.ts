import { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';
import { createHash } from 'node:crypto';
import { jsonText } from '../../platform/dotnet-json.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { denied, lockFirm, refusal } from './billing.js';
import { uuidv7 } from '../../platform/uuid.js';
import { workflowExperienceConfigurable as canConfigure, workflowExperienceReadable as canRead } from './workflow-templates.js';

/**
 * Practice workflow reminder rules (source WorkflowReminderRuleService, docs/parity D-P29): firm-wide internal reminder
 * policy. A rule never sends mail, approves work or satisfies a gate. A firm Partner drafts a revision; another Partner,
 * neither its author nor its last editor, reviews the exact saved digest; a Partner publishes the exact reviewed
 * revision, superseding the published one; a Partner may suspend and resume the published rule. Reviewed content is
 * sealed by its digest here and by a database guard.
 */
type Tx = Prisma.TransactionClient;
type Actor = Pick<StaffSessionActor, 'userId' | 'firmId'>;
type PublishingActor = Pick<StaffSessionActor, 'userId' | 'firmId' | 'generation'>;
type RuleRow = Prisma.WorkflowReminderRuleGetPayload<object>;
type RevisionRow = Prisma.WorkflowReminderRuleRevisionGetPayload<object>;

const INVALID = 'workflow.reminder.invalid';
const NEEDS_REVISION = 'workflow.reminder.needs-revision';
const DRAFT = 'DRAFT';
const REVIEWED = 'REVIEWED';
const PUBLISHED = 'PUBLISHED';
const SUPERSEDED = 'SUPERSEDED';
const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';
const MAXIMUM_WINDOWS = 100;
/** Source DateTimeOffset default (0001-01-01T00:00:00+00:00). */
const MIN_INSTANT = new Date('0001-01-01T00:00:00.000Z').getTime();

/**
 * Reminder execution (source WorkflowReminderOptions.Enabled and the reminder worker) creates follow-up tasks from
 * engagement workflow tasks and PBC due dates. Neither exists in this application yet, so execution is reported as
 * disabled by server configuration until that worker is ported (D-P29); rules can still be drafted, reviewed and published.
 */
const REMINDER_EXECUTION_ENABLED = false;

/** .NET string.Trim: Unicode white space only. */
const trim = (value: string) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const isDigest = (value: string | null): value is string => value !== null && /^[0-9a-f]{64}$/.test(value);
const validTime = (value: string) => /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);

export type WorkflowReminderRuleDefinitionRequest = {
  name: string | null; sourceKind: string | null; recipientKind: string | null; offsetDays: number; repeatEveryDays: number;
  timeZoneId: string | null; quietHoursStart: string | null; quietHoursEnd: string | null;
  /** Null is the source DateTimeOffset default: a missing value. */
  effectiveFromUtc: Date | null; maxScheduledWindowCount: number | null;
};
export type WorkflowReminderRuleDraftRequest = {
  ruleId: string | null; definition: WorkflowReminderRuleDefinitionRequest | null; expectedRevision: number | null;
  requestKey: string | null;
};
export type WorkflowReminderRuleDecisionRequest = { expectedRevision: number; contentDigest: string | null; rationale: string | null };
export type WorkflowReminderRuleStateRequest = {
  expectedRevision: number; publishedRevisionId: string; contentDigest: string | null; rationale: string | null;
};

type Definition = {
  name: string; sourceKind: string; recipientKind: string; offsetDays: number; repeatEveryDays: number; timeZoneId: string;
  quietHoursStart: string; quietHoursEnd: string; effectiveFromUtc: Date; maxScheduledWindowCount: number | null;
};

type Normalized = { value: Definition; error: null } | { value: null; error: string };

/**
 * Source TimeZoneInfo.FindSystemTimeZoneById on Linux: an IANA zone id, matched with its own letter case. A fixed UTC
 * offset or a Windows zone id is not a zone the platform database names (D-P29).
 */
function supportedZone(zone: string): boolean {
  if (/^[+-]/.test(zone)) return false;
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return false;
  }
  return resolved === zone || resolved.toLowerCase() !== zone.toLowerCase();
}

/** Source NormalizeAndValidate, with its messages and checks in the same order. */
export function normalizeReminderRule(definition: WorkflowReminderRuleDefinitionRequest | null,
  allowLegacyUnboundedRecurring = false): Normalized {
  if (definition === null) return { value: null, error: 'Provide every required reminder rule field.' };
  const name = trim(definition.name ?? '');
  const source = trim(definition.sourceKind ?? '').toUpperCase();
  const recipient = trim(definition.recipientKind ?? '').toUpperCase();
  const zone = trim(definition.timeZoneId ?? '');
  const quietStart = trim(definition.quietHoursStart ?? '');
  const quietEnd = trim(definition.quietHoursEnd ?? '');
  const max = definition.maxScheduledWindowCount;
  const missingRecurringBound = definition.repeatEveryDays > 0 && max === null;
  const invalidRecurringBound = (max !== null && (max < 1 || max > MAXIMUM_WINDOWS)) ||
    (definition.repeatEveryDays === 0 && max !== null);
  if (name.length < 2 || name.length > 160 || (source !== 'TASK_DUE' && source !== 'PBC_DUE') ||
      (recipient !== 'RESPONSIBLE_STAFF' && recipient !== 'ENGAGEMENT_REVIEWER') ||
      definition.offsetDays < -30 || definition.offsetDays > 365 || definition.repeatEveryDays < 0 || definition.repeatEveryDays > 90 ||
      invalidRecurringBound || (missingRecurringBound && !allowLegacyUnboundedRecurring) ||
      zone.length < 1 || zone.length > 100 || !validTime(quietStart) || !validTime(quietEnd) ||
      definition.effectiveFromUtc === null || definition.effectiveFromUtc.getTime() === MIN_INSTANT)
    return {
      value: null, error: missingRecurringBound && !allowLegacyUnboundedRecurring
        ? 'A repeating reminder rule requires an explicit maximum scheduled-window count from 1 to 100.'
        : 'Enter a name, supported source and recipient, bounded thresholds, timezone, quiet hours, and effective date.',
    };
  if (!supportedZone(zone)) return { value: null, error: 'Choose a supported timezone.' };
  return {
    value: {
      name, sourceKind: source, recipientKind: recipient, offsetDays: definition.offsetDays, repeatEveryDays: definition.repeatEveryDays,
      timeZoneId: zone, quietHoursStart: quietStart, quietHoursEnd: quietEnd, effectiveFromUtc: new Date(definition.effectiveFromUtc.getTime()),
      maxScheduledWindowCount: max,
    },
    error: null,
  };
}

const requiresRevision = (definition: Definition) => definition.repeatEveryDays > 0 && definition.maxScheduledWindowCount === null;

/** System.Text.Json writes a UTC DateTimeOffset as round-trip text with trailing fractional zeros removed and +00:00. */
export function dotnetUtcInstant(value: Date): string {
  const iso = value.toISOString();
  const fraction = iso.slice(20, 23).replace(/0+$/, '');
  return `${iso.slice(0, 19)}${fraction ? `.${fraction}` : ''}+00:00`;
}

/**
 * Source WorkflowReminderRuleDefinition in web JSON: camelCase, in record order, a null window bound omitted. Strings
 * go through the default encoder, but Utf8JsonWriter formats a DateTimeOffset directly, so its "+" is not escaped.
 */
function definitionJson(definition: Definition): string {
  return `{"name":${jsonText(definition.name)},"sourceKind":${jsonText(definition.sourceKind)},` +
    `"recipientKind":${jsonText(definition.recipientKind)},"offsetDays":${definition.offsetDays},` +
    `"repeatEveryDays":${definition.repeatEveryDays},"timeZoneId":${jsonText(definition.timeZoneId)},` +
    `"quietHoursStart":${jsonText(definition.quietHoursStart)},"quietHoursEnd":${jsonText(definition.quietHoursEnd)},` +
    `"effectiveFromUtc":"${dotnetUtcInstant(definition.effectiveFromUtc)}"` +
    (definition.maxScheduledWindowCount === null ? '' : `,"maxScheduledWindowCount":${definition.maxScheduledWindowCount}`) + '}';
}

const sha256 = (json: string) => createHash('sha256').update(json).digest('hex');

/** Source Digest: SHA-256 of the canonical definition's web JSON. */
export const workflowReminderRuleDigest = (definition: Definition) => sha256(definitionJson(definition));

/** Source CreationRequestDigest: the anonymous { requestedRuleId, creatorUserId, definition } in web JSON. */
const creationRequestDigest = (requestedRuleId: string | null, creatorUserId: string, definition: Definition) =>
  sha256(`{"requestedRuleId":${requestedRuleId === null ? 'null' : `"${requestedRuleId}"`},"creatorUserId":"${creatorUserId}",` +
    `"definition":${definitionJson(definition)}}`);

const definitionOf = (revision: RevisionRow): WorkflowReminderRuleDefinitionRequest => ({
  name: revision.name, sourceKind: revision.sourceKind, recipientKind: revision.recipientKind, offsetDays: revision.offsetDays,
  repeatEveryDays: revision.repeatEveryDays, timeZoneId: revision.timeZoneId, quietHoursStart: revision.quietHoursStart,
  quietHoursEnd: revision.quietHoursEnd, effectiveFromUtc: revision.effectiveFromUtc, maxScheduledWindowCount: revision.maxScheduledWindowCount,
});

/** Source TryGetVerifiedDefinition: the saved content re-normalized and matched against its digest. */
function verified(revision: RevisionRow): { definition: Definition; matches: boolean } {
  const normalized = normalizeReminderRule(definitionOf(revision), true);
  if (normalized.value !== null && workflowReminderRuleDigest(normalized.value) === revision.contentDigest)
    return { definition: normalized.value, matches: true };
  // Source ToDefinition: the stored columns as they are, shown with the digest mismatch as the blocker.
  return {
    definition: {
      name: revision.name, sourceKind: revision.sourceKind, recipientKind: revision.recipientKind, offsetDays: revision.offsetDays,
      repeatEveryDays: revision.repeatEveryDays, timeZoneId: revision.timeZoneId, quietHoursStart: revision.quietHoursStart,
      quietHoursEnd: revision.quietHoursEnd, effectiveFromUtc: revision.effectiveFromUtc, maxScheduledWindowCount: revision.maxScheduledWindowCount,
    },
    matches: false,
  };
}

function rationaleOf(value: string | null, message: string): string {
  const note = trim(value ?? '');
  if (note.length < 5 || note.length > 1000) throw refusal(INVALID, message);
  return note;
}

const lockRule = async (tx: Tx, firmId: string, ruleId: string): Promise<RuleRow | null> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "WorkflowReminderRule" WHERE "firmId" = ${firmId}::uuid AND id = ${ruleId}::uuid FOR UPDATE`;
  return rows.length === 1 ? tx.workflowReminderRule.findUnique({ where: { id: ruleId } }) : null;
};

const lockRevision = async (tx: Tx, firmId: string, ruleId: string, revisionId: string): Promise<RevisionRow | null> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "WorkflowReminderRuleRevision"
    WHERE "firmId" = ${firmId}::uuid AND "ruleId" = ${ruleId}::uuid AND id = ${revisionId}::uuid FOR UPDATE`;
  return rows.length === 1 ? tx.workflowReminderRuleRevision.findUnique({ where: { id: revisionId } }) : null;
};

const decision = (actor: Actor, ruleId: string, revisionId: string, kind: string, digest: string, rationale: string, at: Date) => ({
  id: uuidv7(), firmId: actor.firmId, ruleId, ruleRevisionId: revisionId, kind, contentDigest: digest, rationale,
  actorUserId: actor.userId, occurredAt: at,
});

const iso = (value: Date | null) => value?.toISOString() ?? null;

/** Source BuildView. */
function view(rule: RuleRow, revision: RevisionRow, actor: Actor, canManage: boolean) {
  const { definition, matches } = verified(revision);
  const currentPublished = rule.currentPublishedRevisionId === revision.id && revision.status === PUBLISHED;
  const suspended = rule.suspendedAt !== null;
  const independentReview = revision.reviewedByUserId !== null &&
    revision.reviewedByUserId !== revision.createdByUserId && revision.reviewedByUserId !== revision.lastEditedByUserId;
  const needsRevision = requiresRevision(definition);
  const canReview = canManage && revision.status === DRAFT && matches && !needsRevision &&
    revision.createdByUserId !== actor.userId && revision.lastEditedByUserId !== actor.userId;
  const canPublish = canManage && revision.status === REVIEWED && independentReview && matches && !needsRevision;
  const canSuspend = canManage && currentPublished && !suspended && matches;
  const canResume = canManage && currentPublished && suspended && matches && !needsRevision;
  const blocker = !matches ? 'Saved rule content does not match its canonical digest.'
    : needsRevision ? 'This legacy repeating rule needs a new independently reviewed revision with a maximum scheduled-window count.'
    : revision.status === PUBLISHED && !currentPublished ? 'This published revision is no longer current.'
    : currentPublished && suspended ? 'This rule is suspended.'
    : revision.status !== PUBLISHED ? 'Only a published rule can create reminder intents.'
    : null;
  return {
    ruleId: rule.id, revisionId: revision.id, version: revision.version,
    definition: {
      name: definition.name, sourceKind: definition.sourceKind, recipientKind: definition.recipientKind,
      offsetDays: definition.offsetDays, repeatEveryDays: definition.repeatEveryDays, timeZoneId: definition.timeZoneId,
      quietHoursStart: definition.quietHoursStart, quietHoursEnd: definition.quietHoursEnd,
      effectiveFromUtc: definition.effectiveFromUtc.toISOString(), maxScheduledWindowCount: definition.maxScheduledWindowCount,
    },
    status: revision.status, contentDigest: revision.contentDigest, revision: Number(revision.revision), ruleRevision: Number(rule.revision),
    createdByUserId: revision.createdByUserId, lastEditedByUserId: revision.lastEditedByUserId,
    reviewedByUserId: revision.reviewedByUserId, publishedByUserId: revision.publishedByUserId,
    createdAt: revision.createdAt.toISOString(), updatedAt: revision.updatedAt.toISOString(),
    reviewedAt: iso(revision.reviewedAt), publishedAt: iso(revision.publishedAt), suspended,
    canEdit: canManage && revision.status === DRAFT && matches, canReview, canPublish, canSuspend, canResume, blocker,
  };
}

export type WorkflowReminderRuleRevisionView = ReturnType<typeof view>;

/** Source ListAsync: the firm's rules newest first, each with its latest revision, in keyset pages. */
export async function listWorkflowReminderRules(actor: Actor, after: { createdAt: Date; ruleId: string } | null, pageSize: number) {
  if (pageSize < 1 || pageSize > 100 || (after !== null && (after.ruleId === EMPTY_GUID || after.createdAt.getTime() === MIN_INSTANT)))
    throw refusal(INVALID, 'Provide a valid bounded page and reminder options.');
  if (!(await canRead(actor))) throw denied();
  const canManage = await canConfigure(actor);
  const rules = await db.workflowReminderRule.findMany({
    where: {
      firmId: actor.firmId,
      ...(after === null ? {} : { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.ruleId } }] }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: pageSize + 1,
  });
  const hasMore = rules.length > pageSize;
  if (hasMore) rules.pop();
  const revisions = await db.workflowReminderRuleRevision.findMany({
    where: { firmId: actor.firmId, ruleId: { in: rules.map(rule => rule.id) } }, orderBy: [{ version: 'desc' }],
  });
  const items = rules.map(rule => {
    const latest = revisions.find(revision => revision.ruleId === rule.id) ?? null;
    return {
      ruleId: rule.id, revisionId: latest?.id ?? null, version: latest?.version ?? null, name: latest?.name ?? null,
      status: latest?.status ?? null, suspended: rule.suspendedAt !== null, revision: Number(rule.revision),
      createdAt: rule.createdAt.toISOString(), lastEvaluatedAt: iso(rule.lastEvaluatedAt), lastEvaluationCode: rule.lastEvaluationCode,
    };
  });
  const last = rules.at(-1);
  return {
    executionEnabled: REMINDER_EXECUTION_ENABLED, canManage, items, hasMore,
    nextCursor: hasMore && last ? { createdAt: last.createdAt.toISOString(), ruleId: last.id } : null,
  };
}

/** Source GetAsync: a revision of another rule or firm is refused as access denied. */
export async function workflowReminderRuleRevision(actor: Actor, ruleId: string, revisionId: string) {
  if (!(await canRead(actor))) throw denied();
  const [rule, revision] = await Promise.all([
    db.workflowReminderRule.findFirst({ where: { firmId: actor.firmId, id: ruleId } }),
    db.workflowReminderRuleRevision.findFirst({ where: { firmId: actor.firmId, ruleId, id: revisionId } }),
  ]);
  if (rule === null || revision === null) throw denied();
  return view(rule, revision, actor, await canConfigure(actor));
}

/** Source ReceiptAsync: the current view of the caller's own retained draft-creation request. */
export async function workflowReminderRuleReceipt(actor: Actor, requestKey: string) {
  if (requestKey === EMPTY_GUID) throw refusal(INVALID, 'Provide the reminder draft request key.');
  if (!(await canConfigure(actor))) throw denied();
  const revision = await db.workflowReminderRuleRevision.findFirst({
    where: { firmId: actor.firmId, creationRequestKey: requestKey, createdByUserId: actor.userId },
  });
  const rule = revision === null ? null : await db.workflowReminderRule.findFirst({ where: { firmId: actor.firmId, id: revision.ruleId } });
  // A configuration grant can be revoked while the receipt rows are being read.
  if (!(await canConfigure(actor))) throw denied();
  if (revision === null || rule === null || !isDigest(revision.creationRequestDigest)) throw denied();
  return view(rule, revision, actor, true);
}

/**
 * Source SaveDraftAsync: creates a rule, edits its open draft, or creates the next revision of a published rule. A
 * caller-supplied request key makes creation replayable: the same key and intent answers the retained revision.
 */
export async function saveWorkflowReminderRuleDraft(actor: Actor, request: WorkflowReminderRuleDraftRequest | null) {
  if (!(await canConfigure(actor))) throw denied();
  if (request === null) throw refusal(INVALID, 'Provide a complete reminder rule definition.');
  const requestKey = request.requestKey ?? EMPTY_GUID;
  // A replayed key is canonicalised as the source does before its intent is compared; a draft that would need a
  // window bound is refused below before anything is written.
  const normalized = normalizeReminderRule(request.definition, true);
  if (normalized.value === null) throw refusal(INVALID, normalized.error);
  const definition = normalized.value;
  return db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    if (!(await canConfigure(actor, tx))) throw denied();
    const creationDigest = creationRequestDigest(request.ruleId, actor.userId, definition);
    if (requestKey !== EMPTY_GUID) {
      const prior = await tx.workflowReminderRuleRevision.findFirst({ where: { firmId: actor.firmId, creationRequestKey: requestKey } });
      if (prior !== null) {
        if (!(await canConfigure(actor, tx))) throw denied();
        if (prior.createdByUserId !== actor.userId || (request.ruleId !== null && prior.ruleId !== request.ruleId) ||
            prior.creationRequestDigest !== creationDigest)
          throw refusal('idempotency.conflict', 'This reminder request key is already bound to different creation intent.');
        const priorRule = await tx.workflowReminderRule.findFirst({ where: { firmId: actor.firmId, id: prior.ruleId } });
        if (!(await canConfigure(actor, tx))) throw denied();
        if (priorRule === null) throw denied();
        return view(priorRule, prior, actor, true);
      }
    }
    if (!(await canConfigure(actor, tx))) throw denied();
    if (requiresRevision(definition))
      throw refusal(INVALID, 'A repeating reminder rule requires an explicit maximum scheduled-window count from 1 to 100.');

    const now = new Date();
    const digest = workflowReminderRuleDigest(definition);
    const content = {
      name: definition.name, sourceKind: definition.sourceKind, recipientKind: definition.recipientKind,
      offsetDays: definition.offsetDays, repeatEveryDays: definition.repeatEveryDays,
      maxScheduledWindowCount: definition.maxScheduledWindowCount, timeZoneId: definition.timeZoneId,
      quietHoursStart: definition.quietHoursStart, quietHoursEnd: definition.quietHoursEnd,
      effectiveFromUtc: definition.effectiveFromUtc, contentDigest: digest,
    };
    const newRevision = (ruleId: string, version: number) => ({
      id: uuidv7(), firmId: actor.firmId, ruleId, version, creationRequestKey: requestKey, creationRequestDigest: creationDigest,
      ...content, status: DRAFT, createdByUserId: actor.userId, lastEditedByUserId: actor.userId,
      createdAt: now, updatedAt: now, revision: 1n,
    });

    if (request.ruleId === null) {
      if (request.expectedRevision !== null)
        throw refusal('revision.stale', 'A new reminder rule must not include an existing revision.');
      if (requestKey === EMPTY_GUID) throw refusal(INVALID, 'A request key is required to create a reminder rule.');
      const rule = await tx.workflowReminderRule.create({
        data: { id: uuidv7(), firmId: actor.firmId, createdByUserId: actor.userId, createdAt: now, revision: 1n },
      });
      const revision = await tx.workflowReminderRuleRevision.create({ data: newRevision(rule.id, 1) });
      await tx.workflowReminderRuleDecision.create({
        data: decision(actor, rule.id, revision.id, 'DRAFT_CREATED', digest, 'Draft revision created.', now),
      });
      return view(rule, revision, actor, true);
    }

    const rule = await lockRule(tx, actor.firmId, request.ruleId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (rule === null) throw denied();
    const revisions = await tx.workflowReminderRuleRevision.findMany({
      where: { firmId: actor.firmId, ruleId: rule.id }, orderBy: [{ version: 'desc' }],
    });
    const latest = revisions[0];
    if (latest === undefined) throw refusal('protected-state.denied', 'The reminder rule has no saved revision.');

    if (latest.status === DRAFT) {
      const draft = await lockRevision(tx, actor.firmId, rule.id, latest.id);
      if (!(await canConfigure(actor, tx))) throw denied();
      if (draft === null) throw denied();
      if (request.expectedRevision === null || BigInt(request.expectedRevision) !== rule.revision)
        throw refusal('revision.stale', 'The reminder rule changed; reload it before saving.');
      if (!verified(draft).matches)
        throw refusal(INVALID, 'The saved reminder draft does not match its content digest.');
      const edited = await tx.workflowReminderRuleRevision.update({
        where: { id: draft.id },
        data: { ...content, lastEditedByUserId: actor.userId, updatedAt: now, revision: draft.revision + 1n },
      });
      const updatedRule = await tx.workflowReminderRule.update({ where: { id: rule.id }, data: { revision: rule.revision + 1n } });
      await tx.workflowReminderRuleDecision.create({
        data: decision(actor, rule.id, draft.id, 'DRAFT_EDITED', digest, 'Draft definition edited.', now),
      });
      return view(updatedRule, edited, actor, true);
    }

    if (latest.status === REVIEWED)
      throw refusal('protected-state.denied', 'A reviewed reminder revision is immutable. Publish it or create a later revision after publication.');
    if (request.expectedRevision === null || BigInt(request.expectedRevision) !== rule.revision)
      throw refusal('revision.stale', 'The reminder rule changed; reload it before creating a revision.');
    if (rule.currentPublishedRevisionId === null || (latest.status !== PUBLISHED && latest.status !== SUPERSEDED))
      throw refusal('protected-state.denied', 'A new reminder revision can be created only after a rule has been published.');
    if (latest.status === PUBLISHED && latest.id !== rule.currentPublishedRevisionId)
      throw refusal('gate.blocked', 'The current published reminder revision is inconsistent.');
    if (requestKey === EMPTY_GUID) throw refusal(INVALID, 'A request key is required to create a reminder revision.');
    const revision = await tx.workflowReminderRuleRevision.create({ data: newRevision(rule.id, latest.version + 1) });
    const updatedRule = await tx.workflowReminderRule.update({ where: { id: rule.id }, data: { revision: rule.revision + 1n } });
    await tx.workflowReminderRuleDecision.create({
      data: decision(actor, rule.id, revision.id, 'DRAFT_CREATED', digest, 'Draft revision created.', now),
    });
    return view(updatedRule, revision, actor, true);
  });
}

/** Source ReviewAsync: an independent review of the exact saved draft and its digest. */
export async function reviewWorkflowReminderRule(actor: Actor, ruleId: string, revisionId: string, request: WorkflowReminderRuleDecisionRequest): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const note = rationaleOf(request.rationale, 'Review rationale must contain 5 to 1,000 characters.');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const rule = await lockRule(tx, actor.firmId, ruleId);
    const revision = rule === null ? null : await lockRevision(tx, actor.firmId, ruleId, revisionId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (rule === null || revision === null) throw denied();
    if (revision.status !== DRAFT) throw refusal('protected-state.denied', 'Only a draft reminder revision can be reviewed.');
    if (revision.revision !== BigInt(request.expectedRevision))
      throw refusal('revision.stale', 'The reminder draft changed; review the current revision.');
    if (revision.createdByUserId === actor.userId || revision.lastEditedByUserId === actor.userId)
      throw refusal('protected-state.denied', 'A reminder rule author or last editor cannot review that revision.');
    const { definition, matches } = verified(revision);
    if (!matches) throw refusal(INVALID, 'The saved reminder definition is invalid or its digest does not match.');
    if (requiresRevision(definition))
      throw refusal(NEEDS_REVISION, 'A repeating reminder rule needs an explicit reviewed maximum scheduled-window count before review.');
    const digest = workflowReminderRuleDigest(definition);
    if (!isDigest(request.contentDigest) || digest !== revision.contentDigest || digest !== request.contentDigest)
      throw refusal(INVALID, 'The saved reminder definition or review digest is invalid.');
    const now = new Date();
    await tx.workflowReminderRuleRevision.update({
      where: { id: revision.id },
      data: { status: REVIEWED, reviewedByUserId: actor.userId, reviewedAt: now, revision: revision.revision + 1n, updatedAt: now },
    });
    await tx.workflowReminderRule.update({ where: { id: rule.id }, data: { revision: rule.revision + 1n } });
    await tx.workflowReminderRuleDecision.create({ data: decision(actor, rule.id, revision.id, 'REVIEWED', digest, note, now) });
  });
  return true;
}

/** Source PublishAsync: publishes the exact independently reviewed revision and supersedes the current one. */
export async function publishWorkflowReminderRule(actor: PublishingActor, ruleId: string, revisionId: string,
  request: WorkflowReminderRuleDecisionRequest): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const note = rationaleOf(request.rationale, 'Publication rationale must contain 5 to 1,000 characters.');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const rule = await lockRule(tx, actor.firmId, ruleId);
    const revision = rule === null ? null : await lockRevision(tx, actor.firmId, ruleId, revisionId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (rule === null || revision === null) throw denied();
    if (revision.status !== REVIEWED || revision.revision !== BigInt(request.expectedRevision) || revision.reviewedByUserId === null ||
        revision.reviewedByUserId === revision.createdByUserId || revision.reviewedByUserId === revision.lastEditedByUserId)
      throw refusal('revision.stale', 'Publish requires the exact independently reviewed reminder revision.');
    const { definition, matches } = verified(revision);
    if (!matches) throw refusal(INVALID, 'The reviewed reminder definition is invalid or its digest does not match.');
    if (requiresRevision(definition))
      throw refusal(NEEDS_REVISION, 'A repeating reminder rule needs an explicit reviewed maximum scheduled-window count before publication.');
    const digest = workflowReminderRuleDigest(definition);
    if (!isDigest(request.contentDigest) || digest !== revision.contentDigest || digest !== request.contentDigest)
      throw refusal(INVALID, 'The reviewed reminder definition or publication digest is invalid.');

    let current: RevisionRow | null = null;
    if (rule.currentPublishedRevisionId !== null) {
      current = await lockRevision(tx, actor.firmId, rule.id, rule.currentPublishedRevisionId);
      if (current === null || current.status !== PUBLISHED)
        throw refusal('gate.blocked', 'The current published reminder revision is inconsistent.');
    }
    const now = new Date();
    if (current !== null) {
      await tx.workflowReminderRuleRevision.update({
        where: { id: current.id }, data: { status: SUPERSEDED, revision: current.revision + 1n, updatedAt: now },
      });
      await tx.workflowReminderRuleDecision.create({
        data: decision(actor, rule.id, current.id, 'SUPERSEDED', current.contentDigest, `Superseded by revision ${revision.version}.`, now),
      });
    }
    await tx.workflowReminderRuleRevision.update({
      where: { id: revision.id },
      data: { status: PUBLISHED, publishedByUserId: actor.userId, publishedSessionGeneration: actor.generation, publishedAt: now,
        updatedAt: now, revision: revision.revision + 1n },
    });
    await tx.workflowReminderRule.update({
      where: { id: rule.id }, data: { currentPublishedRevisionId: revision.id, revision: rule.revision + 1n },
    });
    await tx.workflowReminderRuleDecision.create({ data: decision(actor, rule.id, revision.id, 'PUBLISHED', digest, note, now) });
  });
  return true;
}

/** Source ChangeStateAsync: suspends or resumes execution of the exact current published revision. */
async function changeState(actor: Actor, ruleId: string, request: WorkflowReminderRuleStateRequest, suspend: boolean): Promise<true> {
  if (!(await canConfigure(actor))) throw denied();
  const note = rationaleOf(request.rationale, 'State-change rationale must contain 5 to 1,000 characters.');
  if (request.publishedRevisionId === EMPTY_GUID || !isDigest(request.contentDigest))
    throw refusal(INVALID, 'Reference the exact published revision and its content digest.');
  await db.$transaction(async tx => {
    await lockFirm(tx, actor.firmId);
    const rule = await lockRule(tx, actor.firmId, ruleId);
    const revision = rule === null ? null : await lockRevision(tx, actor.firmId, ruleId, request.publishedRevisionId);
    if (!(await canConfigure(actor, tx))) throw denied();
    if (rule === null || revision === null) throw denied();
    if (rule.revision !== BigInt(request.expectedRevision))
      throw refusal('revision.stale', 'The reminder rule state changed; reload before changing it.');
    const { definition, matches } = verified(revision);
    if (rule.currentPublishedRevisionId !== revision.id || revision.status !== PUBLISHED || !matches ||
        request.contentDigest !== revision.contentDigest)
      throw refusal('revision.stale', 'The current published reminder revision changed or its digest is invalid.');
    if (!suspend && requiresRevision(definition))
      throw refusal(NEEDS_REVISION, 'A repeating reminder rule needs an explicit reviewed maximum scheduled-window count before it can resume.');
    if (suspend === (rule.suspendedAt !== null))
      throw refusal('protected-state.denied', suspend ? 'The reminder rule is already suspended.' : 'The reminder rule is not suspended.');
    const now = new Date();
    await tx.workflowReminderRule.update({
      where: { id: rule.id },
      data: suspend
        ? { suspendedAt: now, suspendedByUserId: actor.userId, suspensionReason: note, revision: rule.revision + 1n }
        : { suspendedAt: null, suspendedByUserId: null, suspensionReason: null, revision: rule.revision + 1n },
    });
    await tx.workflowReminderRuleDecision.create({
      data: decision(actor, rule.id, revision.id, suspend ? 'SUSPENDED' : 'RESUMED', revision.contentDigest, note, now),
    });
  });
  return true;
}

export const suspendWorkflowReminderRule = (actor: Actor, ruleId: string, request: WorkflowReminderRuleStateRequest) =>
  changeState(actor, ruleId, request, true);
export const resumeWorkflowReminderRule = (actor: Actor, ruleId: string, request: WorkflowReminderRuleStateRequest) =>
  changeState(actor, ruleId, request, false);

/** Source HistoryAsync: the rule's append-only decisions, newest first, in keyset pages. */
export async function workflowReminderRuleHistory(actor: Actor, ruleId: string, afterId: string | null, pageSize: number) {
  if (pageSize < 1 || pageSize > 100 || afterId === EMPTY_GUID) throw refusal(INVALID, 'Provide a valid bounded history cursor.');
  if (!(await canRead(actor))) throw denied();
  if ((await db.workflowReminderRule.count({ where: { firmId: actor.firmId, id: ruleId } })) === 0) throw denied();
  if (afterId !== null &&
      (await db.workflowReminderRuleDecision.count({ where: { firmId: actor.firmId, ruleId, id: afterId } })) === 0)
    throw refusal(INVALID, 'The history cursor is not part of this reminder rule.');
  const decisions = await db.workflowReminderRuleDecision.findMany({
    where: { firmId: actor.firmId, ruleId, ...(afterId === null ? {} : { id: { lt: afterId } }) },
    orderBy: [{ id: 'desc' }], take: pageSize + 1,
  });
  const hasMore = decisions.length > pageSize;
  if (hasMore) decisions.pop();
  return {
    items: decisions.map(item => ({
      id: item.id, ruleRevisionId: item.ruleRevisionId, kind: item.kind, contentDigest: item.contentDigest,
      rationale: item.rationale, actorUserId: item.actorUserId, occurredAt: item.occurredAt.toISOString(),
    })),
    hasMore, nextAfterId: hasMore ? decisions.at(-1)?.id ?? null : null,
  };
}
