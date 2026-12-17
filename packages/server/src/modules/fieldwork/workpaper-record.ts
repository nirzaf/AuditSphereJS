import { procedureStages } from './procedure-workpaper.js';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { db as root } from '../../platform/db.js';
import { hasCapability, planningCapability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { UiError } from '../../platform/ui-errors.js';
import { blocked, denied } from './period-journal.js';
import { requireIntakeScope } from './period-ui.js';

export const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(n => BigInt(n) <= 9223372036854775807n);
const instant = z.iso.datetime({ offset: true });
const text = z.string();
const record = z.strictObject({
  index: text, title: text, objective: text, templateVersion: text, procedure: text, linkedProcedureTitle: text.nullable(),
  revision, status: text, workPerformed: text.nullable(), conclusion: text.nullable(), createdAt: instant, submittedAt: instant.nullable(),
  submissions: z.array(z.strictObject({ revision, submittedAt: instant, conclusion: text.nullable() })),
  evidence: z.array(z.strictObject({ linkId: z.uuid(), uploadIntentId: z.uuid(), fileName: text,
    contentSha256: text.regex(/^[a-f0-9]{64}$/i), note: text.nullable(), linkedAt: instant })),
  physicalEvidence: z.array(text),
});
const owned = z.strictObject({
  lifecycle: z.enum(['ACTIVE', 'CONSUMED', 'DISCARDED']), draftId: z.uuid(), baseWorkpaperRevision: revision,
  baseInputGeneration: revision, basePolicyGeneration: revision, draftRevision: revision,
  workPerformed: text, conclusion: text, lastSaveId: z.uuid(), lastSavedAt: instant,
});

const submitted = z.strictObject({ revision, submittedAt: instant, workPerformed: text, conclusion: text });

export async function loadPaper(actor: StaffSessionActor, id: string, db: Prisma.TransactionClient) {
  if (!actor.staff) throw denied();
  const paper = await db.retainedWorkpaper.findFirst({ where: { id, procedure: { firmId: actor.firmId } },
    select: { procedureId: true, procedure: { select: { clientId: true, engagementId: true } } } });
  if (!paper) throw denied();
  const { engagementId, clientId } = paper.procedure;
  async function authorize(tx: Prisma.TransactionClient) {
    await requireStaffSession(tx, actor);
    const scope = await requireIntakeScope(tx, actor, engagementId, false);
    if (scope.clientId !== clientId || !(await hasCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope) ||
      await hasCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope))) throw denied();
  }
  await authorize(db);
  const content = await db.retainedWorkpaperContent.findUnique({ where: { workpaperId: id },
    include: { drafts: { where: { ownerUserId: actor.userId } } } });
  if (!content) throw denied();
  const parsed = record.safeParse(content.record);
  const head = () => db.workpaperCommand.findFirst({ where: { workpaperId: id },
    orderBy: { sequence: 'desc' }, select: { sequence: true } });
  const start = await head();
  const latest = await db.workpaperCommand.findFirst({ where: { workpaperId: id, firmId: actor.firmId, actorId: actor.userId },
    orderBy: { sequence: 'desc' }, select: { draft: true } });
  const publication = await db.workpaperCommand.findFirst({ where: { workpaperId: id, firmId: actor.firmId, action: 'SUBMIT' },
    select: { submission: true } });
  const draft = owned.optional().safeParse(latest ? latest.draft : content.drafts[0]?.record);
  if (!parsed.success || !draft.success) throw blocked('The retained workpaper cannot be verified.');
  const value = parsed.data;
  if (publication) {
    const frozen = submitted.parse(publication.submission);
    Object.assign(value, frozen, { status: 'SUBMITTED_SNAPSHOT' });
    value.submissions.push({ revision: frozen.revision, submittedAt: frozen.submittedAt, conclusion: frozen.conclusion });
  }
  value.submissions.sort((a, b) => Number(BigInt(b.revision) - BigInt(a.revision)));
  value.evidence.sort((a, b) => Date.parse(a.linkedAt) - Date.parse(b.linkedAt));
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { inputGeneration: true } });
  if (!client || client.inputGeneration < 1n) throw blocked('Workpaper safety state is unavailable.');
  const baseInputGeneration = String(client.inputGeneration);
  const basePolicyGeneration = String(content.policyGeneration);
  const d = draft.data;
  const changed = d && (d.baseWorkpaperRevision !== value.revision || d.baseInputGeneration !== baseInputGeneration ||
    d.basePolicyGeneration !== basePolicyGeneration);
  if (start?.sequence !== (await head())?.sequence) throw new UiError(409, 'revision.stale', 'The paper changed during inspection.');
  const stage = (await procedureStages(db, { firmId: actor.firmId, clientId, engagementId }, [paper.procedureId])).get(paper.procedureId);
  if (!stage) throw denied();
  await authorize(db);
  const { index, title, revision, status, workPerformed, conclusion, submittedAt } = value;
  const workpaper = { workpaperId: id, clientId, engagementId, index, title, procedureId: paper.procedureId,
    revision, status, inputGeneration: baseInputGeneration, policyGeneration: basePolicyGeneration,
    workPerformed, conclusion, submittedAt, draft: d ? { id: d.draftId, baseWorkpaperRevision: d.baseWorkpaperRevision,
      baseInputGeneration: d.baseInputGeneration, basePolicyGeneration: d.basePolicyGeneration, draftRevision: d.draftRevision,
      lastSaveId: d.lastSaveId, workPerformed: d.workPerformed, conclusion: d.conclusion, lifecycle: d.lifecycle, lastSavedAt: d.lastSavedAt } : null };
  const view = { id, engagementId, ...value, draft: d?.lifecycle === 'ACTIVE' ?
    { workpaperId: id, ...d, lifecycle: changed ? 'TARGET_CHANGED' : 'ACTIVE' } :
    { workpaperId: id, draftId: null, baseWorkpaperRevision: value.revision, baseInputGeneration, basePolicyGeneration,
      draftRevision: '0', workPerformed: value.workPerformed ?? '', conclusion: value.conclusion ?? '',
      lastSaveId: '00000000-0000-0000-0000-000000000000', lastSavedAt: null, lifecycle: d?.lifecycle ?? 'NONE' } };
  return { view, workpaper, changed, procedureStatus: stage.status };
}

export async function workpaperRecord(actor: StaffSessionActor, id: string) {
  const {view} = await root.$transaction(tx => loadPaper(actor, id, tx), { isolationLevel: 'ReadCommitted' });
  return {...view,nativeWorkpaperReservations:true};
}

export async function planningPapers(tx: Prisma.TransactionClient, actor: StaffSessionActor, engagementId: string) {
  const scope = await requireIntakeScope(tx, actor, engagementId, false);
  if (!await planningCapability(tx, actor.userId, 'FIELDWORK_WRITE', scope) &&
      !await planningCapability(tx, actor.userId, 'FIELDWORK_FINALIZE', scope)) return [];
  const papers = await tx.retainedWorkpaperContent.findMany({ where: { workpaper: { procedure: {
    firmId: actor.firmId, clientId: scope.clientId, engagementId } } }, take: 5001,
    select: { workpaperId: true, record: true } });
  if (papers.length > 5000) throw blocked('Narrow the workpaper register before planning.');
  return papers.map(p => {
    const { index, title, status, revision } = record.parse(p.record);
    return { id: p.workpaperId, index, title, status, revision: BigInt(revision) > BigInt(Number.MAX_SAFE_INTEGER) ? revision : Number(revision) };
  }).sort((a, b) => a.index.localeCompare(b.index));
}
