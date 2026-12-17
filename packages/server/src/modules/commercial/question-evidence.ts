import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '../../platform/db.js';
import { inspectReadability } from '../../platform/pdf-readability.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { acceptanceAuthorityFor, counter, guardedAcceptance, hasCurrentContinuance, loadChecklist, recordAnswerLocked } from './client-acceptance-ui.js';

export const MAX_QUESTION_BYTES = 10 * 1024 * 1024;
const identity = z.guid().toLowerCase().refine(v => v !== '00000000-0000-0000-0000-000000000000');
const command = z.object({
  requestId: identity, generation: z.string(), evidenceRevision: z.string(),
  opportunityId: identity.nullish(), engagementId: identity.nullish(), serviceRoute: z.string().trim().max(100).nullish(),
  response: z.object({
    revision: z.string(), answer: z.string().trim().min(1).max(2000),
    evidence: z.string().trim().max(500).nullable().optional(),
  }).strict().optional(),
  reason: z.string().trim().min(3).max(2000).regex(/^\P{Cc}+$/u).optional(),
}).strict();
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const invalid = () => new UiError(400, 'acceptance.evidence.invalid');
const denied = () => new UiError(403, 'scope.denied');
type Upload = { fileName: string; bytes: Buffer; mediaType: string };
const media = {
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpeg: 'image/jpeg', png: 'image/png',
} as const;

function evidenceFormat(name: string, declared?: string): keyof typeof media | null {
  const ext = /^.+\.(pdf|docx?|png|jpe?g)$/i.exec(name)?.[1]?.toLowerCase();
  const format = ext === 'jpg' ? 'jpeg' : ext;
  if (format !== 'pdf' && format !== 'doc' && format !== 'docx' && format !== 'jpeg' && format !== 'png') return null;
  const type = media[format];
  if (declared && declared !== 'application/octet-stream' && declared.toLowerCase() !== type) return null;
  return format;
}

/** Current admission rules (source AcceptanceEvidenceFile.Validate), stricter than historical readability. */
function admissible(bytes: Uint8Array, format: keyof typeof media) {
  return inspectReadability(bytes, `${format}-admission`);
}

export async function recordEvidence(actor: StaffSessionActor, clientId: string, code: string, input: unknown, file?: Upload) {
  const parsed = command.safeParse(input);
  const questionCode = code.trim().toUpperCase();
  if (!parsed.success || !/^(CE|RV)-[0-9]{3}$/.test(questionCode)) throw invalid();
  const { requestId, opportunityId = null, engagementId = null, serviceRoute = null, reason = null } = parsed.data;
  const { response } = parsed.data;
  const expected = counter(parsed.data.evidenceRevision, 0n);
  const generation = counter(parsed.data.generation, 1n);
  if ((response && file) || expected === null || generation === null || (opportunityId && engagementId) ||
      ((opportunityId || engagementId) && !serviceRoute) || Boolean(file) === Boolean(reason)) throw invalid();
  const fileName = file?.fileName.trim() ?? null;
  if (file && (!fileName || fileName.length < 5 || fileName.length > 255 ||
      /[\/\\]|\.\.|\p{Cc}/u.test(fileName) || file.bytes.length > MAX_QUESTION_BYTES)) throw invalid();
  if (!(await acceptanceAuthorityFor(actor, 'FIELDWORK_WRITE', clientId))) throw denied();
  const format = file && fileName ? evidenceFormat(fileName, file.mediaType) : null;
  if (file && !format) throw invalid();
  // Inspect untrusted content outside the write transaction. Existing exact,
  // authorized receipts remain replayable even after upload rules tighten.
  const admitted = !file || (format !== null && await admissible(file.bytes, format));
  const contentSha256 = file ? digest(file.bytes) : null;
  const action = file ? 'ATTACHED' : 'SKIPPED';
  const { firmId, userId: actorUserId } = actor;
  const requestSha256 = digest(JSON.stringify([actorUserId, clientId, questionCode, String(generation), String(expected),
    action, fileName, contentSha256, reason, serviceRoute, opportunityId, engagementId, ...(response ? [response] : [])]));
  return guardedAcceptance(actor, clientId, 'FIELDWORK_WRITE', async (tx, current) => {
    if (opportunityId && !(await tx.opportunity.count({ where: { id: opportunityId, firmId, acceptanceClientId: clientId,
      serviceRoute: serviceRoute!, entityScopeConfirmedByUserId: { not: null }, entityScopeConfirmedAt: { not: null } } }))) throw denied();
    if (engagementId && !(await tx.engagement.count({ where: { id: engagementId, firmId, clientId, serviceRoute } }))) throw denied();
    // A request key is unique across the firm, including concurrent commands on different clients.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${firmId + requestId}, 0))`;
    const prior = await tx.acceptanceQuestionEvidence.findUnique({ where: { firmId_requestId: { firmId, requestId } },
      select: { id: true, requestSha256: true } });
    if (prior) {
      if (prior.requestSha256 !== requestSha256) throw new UiError(409, 'idempotency.conflict');
      return { id: prior.id };
    }
    if (!admitted) throw invalid();
    if (generation !== current) throw new UiError(409, 'generation.stale');
    const checklist = await loadChecklist(tx, firmId, clientId, engagementId, generation, serviceRoute, opportunityId);
    const item = checklist.items.find(i => i.question.code === questionCode);
    // Source 10018fb: any current question may carry an attachment. A deferral still needs a requested document.
    if (!item || (!file && item.question.attachmentRequirement === 'NONE')) throw denied();
    if (!file && !item.question.requiresEvidence) throw invalid();
    if (checklist.path === 'CONTINUANCE' && !(await hasCurrentContinuance(tx, firmId, clientId, generation,
      serviceRoute, opportunityId, engagementId))) throw new UiError(400, 'gate.blocked');
    if ((!file && item.attachment?.action === 'ATTACHED') || checklist.responsesFinalized)
      throw new UiError(400, 'protected-state.denied');
    if (BigInt(item.attachment?.revision ?? 0) !== expected) throw new UiError(409, 'revision.stale');
    // An evaluator can save a new response and defer its document in one transaction.
    // Check the request receipt before either revision so a lost response is safe to retry.
    if (response) {
      const expectedRevision = counter(response.revision, 0n);
      if (expectedRevision === null) throw invalid();
      await recordAnswerLocked(tx, actor, clientId, {
        questionCode, answer: response.answer, evidence: response.evidence || null, state: 'ANSWERED',
        reason: null, serviceRoute, opportunityId, engagementId, expectedGeneration: generation, expectedRevision,
      }, current);
    }
    return tx.acceptanceQuestionEvidence.create({ select: { id: true }, data: {
      id: randomUUID(), firmId, clientId, generation, bank: item.question.bank, questionCode, revision: expected + 1n,
      action, requestId, requestSha256, actorUserId, fileName, contentSha256, content: file ? new Uint8Array(file.bytes) : null,
      byteCount: file?.bytes.length ?? null, skipReason: reason,
    } });
  });
}

export async function downloadEvidence(actor: StaffSessionActor, clientId: string, id: string, preview = false) {
  if (!(await acceptanceAuthorityFor(actor, 'ENGAGEMENT_READ', clientId))) throw denied();
  const row = await db.acceptanceQuestionEvidence.findFirst({
    where: { id, firmId: actor.firmId, clientId, action: 'ATTACHED' },
    select: { fileName: true, content: true, byteCount: true, contentSha256: true },
  });
  if (!row?.content || !row.fileName || row.byteCount !== row.content.length || digest(row.content) !== row.contentSha256 ||
      row.content.length > MAX_QUESTION_BYTES) throw denied();
  const format = evidenceFormat(row.fileName);
  if (!format) throw denied();
  // Word files are download-only. A PDF or image receives an inline disposition only
  // when its exact bytes pass current admission; historical PDFs stay downloadable.
  const inline = preview && (format === 'pdf' || format === 'jpeg' || format === 'png') && await admissible(row.content, format);
  if (!inline && !await inspectReadability(row.content, format)) throw denied();
  if (!await acceptanceAuthorityFor(actor, 'ENGAGEMENT_READ', clientId)) throw denied();
  return { mediaType: media[format], fileName: row.fileName, content: Buffer.from(row.content), inline };
}
