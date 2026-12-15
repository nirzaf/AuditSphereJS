import { z } from 'zod';
import { db } from '../../platform/db.js';
import { hasCapability } from '../../platform/authorization.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { requireStaffSession } from '../../platform/staff-session-lock.js';
import { blocked, denied } from './period-journal.js';
import { requireIntakeScope } from './period-ui.js';

const revision = z.string().regex(/^[1-9]\d{0,18}$/).refine(n => BigInt(n) <= 9223372036854775807n);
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

export async function workpaperRecord(actor: StaffSessionActor, id: string) {
  if (!actor.staff) throw denied();
  const paper = await db.retainedWorkpaper.findFirst({ where: { id, procedure: { firmId: actor.firmId } },
    select: { procedure: { select: { clientId: true, engagementId: true } } } });
  if (!paper) throw denied();
  const { engagementId, clientId } = paper.procedure;
  async function authorize() {
    await requireStaffSession(db, actor);
    const scope = await requireIntakeScope(db, actor, engagementId, false);
    if (scope.clientId !== clientId || !(await hasCapability(db, actor.userId, 'FIELDWORK_WRITE', scope) ||
      await hasCapability(db, actor.userId, 'FIELDWORK_FINALIZE', scope))) throw denied();
  }
  await authorize();
  const content = await db.retainedWorkpaperContent.findUnique({ where: { workpaperId: id },
    include: { drafts: { where: { ownerUserId: actor.userId } } } });
  if (!content) throw denied();
  const parsed = record.safeParse(content.record);
  const draft = owned.optional().safeParse(content.drafts[0]?.record);
  if (!parsed.success || !draft.success) throw blocked('The retained workpaper cannot be verified.');
  const value = parsed.data;
  value.submissions.sort((a, b) => Number(BigInt(b.revision) - BigInt(a.revision)));
  value.evidence.sort((a, b) => Date.parse(a.linkedAt) - Date.parse(b.linkedAt));
  const client = await db.client.findFirst({ where: { id: clientId, firmId: actor.firmId }, select: { inputGeneration: true } });
  if (!client || client.inputGeneration < 1n) throw blocked('Workpaper safety state is unavailable.');
  const baseInputGeneration = String(client.inputGeneration);
  const basePolicyGeneration = String(content.policyGeneration);
  const d = draft.data;
  const changed = d && (d.baseWorkpaperRevision !== value.revision || d.baseInputGeneration !== baseInputGeneration ||
    d.basePolicyGeneration !== basePolicyGeneration);
  await authorize();
  return { id, engagementId, ...value, draft: d?.lifecycle === 'ACTIVE' ?
    { workpaperId: id, ...d, lifecycle: changed ? 'TARGET_CHANGED' : 'ACTIVE' } :
    { workpaperId: id, draftId: null, baseWorkpaperRevision: value.revision, baseInputGeneration, basePolicyGeneration,
      draftRevision: '0', workPerformed: value.workPerformed ?? '', conclusion: value.conclusion ?? '',
      lastSaveId: '00000000-0000-0000-0000-000000000000', lastSavedAt: null, lifecycle: d?.lifecycle ?? 'NONE' } };
}
