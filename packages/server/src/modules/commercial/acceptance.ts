import { ensureEngagementDirectory } from '../governance/public.js';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import { db } from '../../platform/db.js';
import { requireCapability, type Scope } from '../../platform/authorization.js';
import { acceptanceTemplates, clearAcceptanceCaseSchema, createAcceptanceCaseSchema, recordAcceptanceAnswerSchema } from '@auditsphere/contracts';
import { loadEngagement } from './proposals.js';

/**
 * T056-T059: the acceptance/continuance questionnaire feeding the dual-key gate's Key 2.
 * A case pins the exact template version it answers; completing the review requires every
 * required answer (with evidence where the template demands it); the Partner clearance cites
 * the reviewed version; and any post-clearance edit bumps the review version so a stale
 * approval can never satisfy the gate. The completer can never self-clear (T057 AC2).
 *
 * F01 (parity audit 2026-12-14): recording an answer keeps the case in DRAFT. An edit after
 * completion or clearance reopens the case: it bumps the review version and erases the earlier
 * completion and clearance metadata. Clearance re-checks the full answer set, requires a recorded
 * completer at the current version, and is refused to that completer. Every command serializes
 * on the case row, so an edit cannot interleave with a completion or clearance.
 */
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  return parsed.data;
}
type EngagementRow = { firmId: string; clientId: string; id: string };
const scopeOf = (engagement: EngagementRow): Scope => ({ firmId: engagement.firmId, clientId: engagement.clientId, engagementId: engagement.id });
type Answers = Record<string, { answer: string; evidenceRef?: string }>;
type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/** Serializes every acceptance command on the case row (no-op when the case does not exist). */
async function lockCase(tx: Tx, engagementId: string) {
  await tx.$queryRaw`SELECT id FROM "AcceptanceCase" WHERE "engagementId" = ${engagementId}::uuid FOR UPDATE`;
  return tx.acceptanceCase.findUnique({ where: { engagementId } });
}

/** Required template questions that lack an answer, or lack evidence the template demands. */
export function missingAcceptanceAnswers(track: string, templateVersion: string, answers: Answers): string[] {
  const template = acceptanceTemplates[track as keyof typeof acceptanceTemplates];
  if (!template || template.version !== templateVersion) return ['template'];
  return template.required
    .filter(question => {
      const answer = answers[question.id];
      return !answer?.answer?.trim() || (question.evidenceRequired && !answer.evidenceRef?.trim());
    })
    .map(question => question.id);
}

export async function createAcceptanceCase(actorId: string, engagementId: string, input: unknown) {
  const body = parse(createAcceptanceCaseSchema, input);
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    await requireCapability(tx, actorId, 'COMMERCIAL_MANAGE', scopeOf(engagement));
    const existing = await tx.acceptanceCase.findUnique({ where: { engagementId } });
    if (existing) throw new ConflictException('An acceptance case already exists for this engagement');
    const created = await tx.acceptanceCase.create({
      data: {
        firmId: engagement.firmId, clientId: engagement.clientId, engagementId,
        track: body.track, templateVersion: acceptanceTemplates[body.track].version,
      },
    });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'ACCEPTANCE_CASE_CREATED', payload: { caseId: created.id, track: body.track, templateVersion: created.templateVersion } } });
    return { id: created.id, track: created.track, templateVersion: created.templateVersion, status: created.status };
  });
}

export async function recordAcceptanceAnswer(actorId: string, engagementId: string, input: unknown) {
  const body = parse(recordAcceptanceAnswerSchema, input);
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    await requireCapability(tx, actorId, 'COMMERCIAL_MANAGE', scopeOf(engagement));
    const acceptanceCase = await lockCase(tx, engagementId);
    if (!acceptanceCase) throw new NotFoundException('No acceptance case exists for this engagement');
    const template = acceptanceTemplates[acceptanceCase.track as keyof typeof acceptanceTemplates];
    if (template.version !== acceptanceCase.templateVersion || !template.required.some(question => question.id === body.questionId)) {
      throw new BadRequestException(`questionId: '${body.questionId}' is not part of template ${acceptanceCase.templateVersion}`);
    }
    const answers = { ...(acceptanceCase.answers as Answers), [body.questionId]: { answer: body.answer, evidenceRef: body.evidenceRef } };
    // F01: an answer is always a draft. Editing a completed or cleared review reopens it at a new
    // review version and erases the earlier completion and clearance, so neither can be reused.
    const reopened = acceptanceCase.status !== 'DRAFT';
    const updated = await tx.acceptanceCase.update({
      where: { engagementId },
      data: {
        answers,
        status: 'DRAFT',
        reviewVersion: reopened ? acceptanceCase.reviewVersion + 1 : acceptanceCase.reviewVersion,
        completedBy: null, completedAt: null,
        clearedBy: null, clearedAt: null,
      },
    });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: reopened ? 'ACCEPTANCE_ANSWER_RECORDED_REVIEW_VERSION_BUMPED' : 'ACCEPTANCE_ANSWER_RECORDED', payload: { caseId: acceptanceCase.id, questionId: body.questionId, reviewVersion: updated.reviewVersion, reopenedFrom: reopened ? acceptanceCase.status : null } } });
    return { id: updated.id, status: updated.status, reviewVersion: updated.reviewVersion };
  });
}

export async function completeAcceptanceReview(actorId: string, engagementId: string) {
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    await requireCapability(tx, actorId, 'COMMERCIAL_MANAGE', scopeOf(engagement));
    const acceptanceCase = await lockCase(tx, engagementId);
    if (!acceptanceCase) throw new NotFoundException('No acceptance case exists for this engagement');
    if (acceptanceCase.status !== 'DRAFT') throw new ConflictException(`The acceptance review is already ${acceptanceCase.status === 'CLEARED' ? 'cleared' : 'complete'} at review version ${acceptanceCase.reviewVersion}; edit an answer to reopen it`);
    const missing = missingAcceptanceAnswers(acceptanceCase.track, acceptanceCase.templateVersion, acceptanceCase.answers as Answers);
    if (missing.length) throw new ConflictException(`Required answers are missing: ${missing.join(', ')}`);
    const updated = await tx.acceptanceCase.update({
      where: { engagementId },
      data: { status: 'REVIEW_COMPLETE', completedBy: actorId, completedAt: new Date() },
    });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'ACCEPTANCE_REVIEW_COMPLETE', payload: { caseId: acceptanceCase.id, reviewVersion: updated.reviewVersion } } });
    return { id: updated.id, status: updated.status, reviewVersion: updated.reviewVersion };
  });
}

/** T059: the Partner clearance that the dual-key gate's Key 2 reads. */
export async function clearAcceptanceCase(actorId: string, engagementId: string, input: unknown) {
  const body = parse(clearAcceptanceCaseSchema, input);
  const engagement = await loadEngagement(db, engagementId);
  return db.$transaction(async tx => {
    await requireCapability(tx, actorId, 'RISK_PARTNER_CLEAR', scopeOf(engagement));
    const acceptanceCase = await lockCase(tx, engagementId);
    if (!acceptanceCase) throw new NotFoundException('No acceptance case exists for this engagement');
    // The same Partner sends the same clearance again, for example after a lost answer: the first result.
    if (acceptanceCase.status === 'CLEARED' && acceptanceCase.clearedBy === actorId) {
      const first = await tx.riskClearance.findFirst({ where: { engagementId, acceptanceCaseId: acceptanceCase.id, reviewVersion: acceptanceCase.reviewVersion, clearedBy: actorId, reason: body.reason }, select: { id: true } });
      if (first) return { id: acceptanceCase.id, status: acceptanceCase.status, reviewVersion: acceptanceCase.reviewVersion, clearanceId: first.id };
    }
    if (acceptanceCase.status !== 'REVIEW_COMPLETE' || !acceptanceCase.completedBy || !acceptanceCase.completedAt) {
      throw new ConflictException('The acceptance review must be complete before Partner clearance');
    }
    if (acceptanceCase.completedBy === actorId) throw new ConflictException('The preparer of the acceptance review cannot self-clear it');
    // F01: clearance re-checks the answer set it clears instead of trusting the status flag.
    const missing = missingAcceptanceAnswers(acceptanceCase.track, acceptanceCase.templateVersion, acceptanceCase.answers as Answers);
    if (missing.length) throw new ConflictException(`The acceptance review is incomplete and cannot be cleared: ${missing.join(', ')}`);
    const clearance = await tx.riskClearance.create({
      data: {
        firmId: engagement.firmId, clientId: engagement.clientId, engagementId,
        reason: body.reason, clearedBy: actorId,
        acceptanceCaseId: acceptanceCase.id, reviewVersion: acceptanceCase.reviewVersion,
      },
    });
    const updated = await tx.acceptanceCase.update({
      where: { engagementId },
      data: { status: 'CLEARED', clearedBy: actorId, clearedAt: new Date() },
    });
    await ensureEngagementDirectory(tx, actorId, engagement, { clearanceId: clearance.id });
    await tx.auditEvent.create({ data: { engagementId, actorId, action: 'ACCEPTANCE_CASE_CLEARED', payload: { caseId: acceptanceCase.id, clearanceId: clearance.id, reviewVersion: acceptanceCase.reviewVersion } } });
    return { id: updated.id, status: updated.status, reviewVersion: updated.reviewVersion, clearanceId: clearance.id };
  });
}
